//! Kerberos for Remote Desktop's login (NLA). IronRDP logs in with NTLM alone unless it's told to use Kerberos, and
//! a domain can refuse NTLM (the policy "Restrict NTLM: Incoming NTLM traffic"), where Microsoft's client gets in.
//!
//! Logins that work with NTLM must go on working, and IronRDP goes back to NTLM by itself only when the remote computer
//! chooses it. So a domain controller is looked for and tried here first ([`config`]), as IronRDP would wait for one
//! that can't be reached (a VPN that's off, an RD Gateway) without a limit; and when Kerberos fails all the same, for a
//! reason of its own ([`kerberos_failed`]), rdp.rs connects once more with NTLM.
//!
//! From outside the network, where the controller can't be reached, a session can name a KDC proxy: a web server (often
//! the RD Gateway) that passes the Kerberos messages on to it over https.

use std::error::Error;
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::sync::mpsc;
use std::time::Duration;

use ironrdp_connector::credssp::KerberosConfig;
use ironrdp_connector::sspi::{self, ErrorKind};
use reqwest::Url;

/// How long finding and reaching a domain controller may hold up the connection, the DNS lookup included
const LIMIT: Duration = Duration::from_secs(3);
/// The port a domain controller answers Kerberos on, where its address names none
const KERBEROS_PORT: u16 = 88;
/// The domain Windows gives accounts of Azure AD (Entra ID), which has no domain controller to ask for tickets. Offered
/// Kerberos, IronRDP could also log such an account in by signing with this PC's own RSA key, through the rsa crate with
/// the Marvin attack's weakness (RUSTSEC-2023-0071, set aside in deny.toml because no such key is used).
const AZURE_AD: &str = "AzureAD";

/// What IronRDP needs to log in with Kerberos, when `host` and the login are ones it can work for and the domain has a
/// controller that answers; None for NTLM. `proxy` is the session's KDC proxy, "" for none.
pub fn config(host: &str, domain: Option<&str>, username: &str, proxy: &str) -> Option<KerberosConfig> {
    config_from(host, domain, username, proxy, LIMIT, sspi::detect_kdc_url)
}

/// [`config`], with `find` giving the address of a domain's controller ("tcp://dc.corp.local:88")
fn config_from(
    host: &str,
    domain: Option<&str>,
    username: &str,
    proxy: &str,
    limit: Duration,
    find: impl Fn(&str) -> Option<Url> + Send + 'static,
) -> Option<KerberosConfig> {
    let realm = realm(host, domain, username)?;
    // the proxy first, as the session asks for it; inside the network, where it may not answer, the controller itself
    let Some(tickets) = answering_proxy(proxy, limit).or_else(|| answering_controller(realm.clone(), limit, find)) else {
        crate::applog::info(format!("Remote Desktop to {host}: no domain controller of {realm} answers, so it logs in with NTLM"));
        return None;
    };
    crate::applog::info(format!("Remote Desktop to {host} logs in with Kerberos, from {tickets}"));
    // the address found is given, so IronRDP uses the one that answered rather than looking again
    Some(KerberosConfig { kdc_proxy_url: Some(tickets), hostname: "SuperXTerminal".into() })
}

/// The address of the KDC proxy a session names: a computer's name (and port) alone is one at the usual place,
/// /KdcProxy. None for no proxy, or one that isn't https: the password could be guessed from what's sent to it.
fn proxy_address(proxy: &str) -> Option<Url> {
    let proxy = proxy.trim();
    if proxy.is_empty() {
        return None;
    }
    let address = if proxy.contains("://") { proxy.to_string() } else { format!("https://{proxy}/KdcProxy") };
    Url::parse(&address).ok().filter(|url| url.scheme() == "https")
}

/// The address of the session's KDC proxy, if it takes a connection within `limit`
fn answering_proxy(proxy: &str, limit: Duration) -> Option<Url> {
    if proxy.trim().is_empty() {
        return None;
    }
    let Some(address) = proxy_address(proxy) else {
        crate::applog::warn(format!("The KDC proxy {proxy} isn't a computer's name or an https address, so it isn't used"));
        return None;
    };
    let answering = within(limit, move || answers(&address, limit).then_some(address));
    if answering.is_none() {
        crate::applog::warn(format!("The KDC proxy {proxy} doesn't answer"));
    }
    answering
}

/// The computer's name of the session's KDC proxy, as an .rdp file has it (kdcproxyname); None for no proxy
pub fn proxy_name(proxy: &str) -> Option<String> {
    let address = proxy_address(proxy)?;
    let name = address.host_str()?;
    Some(address.port().map_or(name.to_string(), |port| format!("{name}:{port}")))
}

/// Whether a connection tried with Kerberos failed for a reason of Kerberos's own, which NTLM may do without: the
/// controller went away, the clocks are too far apart, or the domain doesn't know the remote computer by the name the
/// session has (an alias). Not when the password was refused or has expired, or the remote computer itself answered
/// with an error (`nstatus`): trying the same login again would count twice towards locking the account.
pub fn kerberos_failed(error: &(dyn Error + 'static)) -> bool {
    // IronRDP's own error is around it
    let mut cause = Some(error);
    while let Some(error) = cause {
        if let Some(login) = error.downcast_ref::<sspi::Error>() {
            return login.nstatus.is_none()
                && matches!(
                    login.error_type,
                    ErrorKind::NoAuthenticatingAuthority
                        | ErrorKind::TimeSkew
                        | ErrorKind::UnknownCredentials
                        | ErrorKind::OperationNotSupported
                        | ErrorKind::NoTgtReply
                );
        }
        // the KDC proxy couldn't be asked, or answered with an error: nothing else in the login goes over the web
        if error.is::<reqwest::Error>() {
            return true;
        }
        cause = error.source();
    }
    false
}

/// The Kerberos realm (the domain's name in capitals) to log in to, or None where Kerberos can't work: a computer
/// given by its IP address (Kerberos knows computers by name), a local account, or an
/// Azure AD one ([`AZURE_AD`]).
fn realm(host: &str, domain: Option<&str>, username: &str) -> Option<String> {
    if host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok() {
        return None;
    }
    let domain = domain.or_else(|| username.rsplit_once('@').map(|(_, domain)| domain))?;
    (!domain.is_empty() && !domain.eq_ignore_ascii_case(AZURE_AD)).then(|| domain.to_uppercase())
}

/// The address `find` gives for the realm's controller, if it takes a connection within `limit`. One offered over UDP
/// alone doesn't count: IronRDP sends those from 127.0.0.1, which reaches no other computer.
fn answering_controller(realm: String, limit: Duration, find: impl Fn(&str) -> Option<Url> + Send + 'static) -> Option<Url> {
    // DNS has no controllers under a domain's short name ("CORP"): looking would only hold up every such login
    if !realm.contains('.') {
        return None;
    }
    within(limit, move || find(&realm).filter(|address| address.scheme() == "tcp" && answers(address, limit)))
}

/// What `look` gives, if it's done within `limit`. On a thread of its own, as the system's DNS lookup has no limit to
/// set: one that's still waiting is left to end by itself.
fn within<T: Send + 'static>(limit: Duration, look: impl FnOnce() -> Option<T> + Send + 'static) -> Option<T> {
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tell.send(look());
    });
    told.recv_timeout(limit).ok().flatten()
}

/// Whether the computer at `address` takes a TCP connection
fn answers(address: &Url, limit: Duration) -> bool {
    let Some(name) = address.host_str() else { return false };
    let port = address.port_or_known_default().unwrap_or(KERBEROS_PORT);
    let Ok(mut addresses) = (name.trim_matches(['[', ']']), port).to_socket_addrs() else { return false };
    addresses.any(|a| TcpStream::connect_timeout(&a, limit).is_ok())
}

/// What to tell the user when the remote computer refused NTLM itself, rather than the username or password: the
/// codes are SEC_E_UNSUPPORTED_FUNCTION, which a server restricting NTLM by policy answers, and STATUS_NTLM_BLOCKED.
pub fn ntlm_refused(error: &str) -> Option<String> {
    let lower = error.to_lowercase();
    (lower.contains("0x80090302") || lower.contains("0xc0000418")).then(|| {
        format!(
            "The remote computer doesn't seem to accept NTLM logins, only Kerberos. For Kerberos, the session's host \
             must be the computer's full name (server.corp.local), not an IP address, the username must have the \
             domain's full name (user@corp.local), and the domain controller must be reachable from here, or through a KDC proxy (RDP options). ({error})"
        )
    })
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;

    use ironrdp_connector::credssp::CredsspSequence;
    use ironrdp_connector::{ConnectorError, ConnectorErrorKind, Credentials, ServerName};
    use sspi::credssp::{ClientState, NStatusCode, TsRequest};
    use sspi::generator::GeneratorState;

    use super::*;

    /// Long enough for a connection on this computer, however busy
    const PLENTY: Duration = Duration::from_secs(10);
    /// How a message names Kerberos among the logins it offers: Microsoft's number for it, 1.2.840.48018.1.2.2
    const KERBEROS: &[u8] = &[0x2a, 0x86, 0x48, 0x82, 0xf7, 0x12, 0x01, 0x02, 0x02];

    /// What [`config`] gives, with the domain's controller at `controller`
    fn config(host: &str, domain: Option<&str>, username: &str, controller: Option<String>) -> Option<KerberosConfig> {
        config_from(host, domain, username, "", PLENTY, move |_| Some(Url::parse(controller.as_ref()?).unwrap()))
    }

    /// Whether the login's first message to the remote computer offers Kerberos, as IronRDP's client engine makes it
    fn offers_kerberos(host: &str, domain: Option<&str>, username: &str, kerberos: Option<KerberosConfig>) -> bool {
        let credentials = Credentials::UsernamePassword { username: username.into(), password: "secret".into() };
        let protocol = ironrdp_pdu::nego::SecurityProtocol::HYBRID;
        let (mut sequence, request): (_, TsRequest) =
            CredsspSequence::init(credentials, domain, protocol, ServerName::new(host), vec![0; 32], kerberos).unwrap();
        let mut steps = sequence.process_ts_request(request);
        let GeneratorState::Completed(Ok(ClientState::ReplyNeeded(message))) = steps.start() else {
            panic!("no first message for the remote computer");
        };
        let token = message.nego_tokens.expect("a login in the message");
        token.windows(KERBEROS.len()).any(|w| w == KERBEROS)
    }

    /// A controller that takes connections on this computer, and its address
    fn controller() -> (TcpListener, String) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("tcp://{}", listener.local_addr().unwrap());
        (listener, address)
    }

    #[test]
    fn a_domain_login_offers_kerberos_from_the_domain_controller_that_answers() {
        let (_open, address) = controller();
        for (domain, username) in [(None, "me@corp.local"), (Some("corp.local"), "me")] {
            let kerberos = config("server.corp.local", domain, username, Some(address.clone()));
            let from = kerberos.as_ref().and_then(|k| k.kdc_proxy_url.as_ref()).map(|url| url.to_string());
            assert_eq!(from.as_deref(), Some(address.as_str()), "{username}");
            assert!(offers_kerberos("server.corp.local", domain, username, kerberos), "{username}");
        }
    }

    #[test]
    fn a_login_stays_with_ntlm_when_no_domain_controller_answers() {
        let (open, address) = controller();
        drop(open);
        for controller in [None, Some(address), Some("udp://127.0.0.1:88".to_string())] {
            assert!(config("server.corp.local", None, "me@corp.local", controller).is_none());
        }
        assert!(!offers_kerberos("server.corp.local", None, "me@corp.local", None));
    }

    #[test]
    fn a_login_kerberos_cant_do_stays_with_ntlm() {
        let (_open, address) = controller();
        for (host, domain, username) in [
            ("192.168.0.9", None, "me@corp.local"),
            ("server.corp.local", None, "me"),
            ("server.corp.local", Some("CORP"), "me"),
        ] {
            assert!(config(host, domain, username, Some(address.clone())).is_none(), "{host} {domain:?} {username}");
        }
    }

    #[test]
    fn a_slow_lookup_of_the_domain_controller_doesnt_hold_up_the_connection() {
        // the lookup waits until the test is done with it
        let (done, waiting) = mpsc::channel::<()>();
        let waiting = std::sync::Mutex::new(waiting);
        let found = answering_controller("CORP.LOCAL".into(), Duration::from_millis(50), move |_| {
            let _ = waiting.lock().unwrap().recv();
            Url::parse("tcp://127.0.0.1:88").ok()
        });
        assert_eq!(found, None);
        drop(done);
    }

    #[test]
    fn a_session_with_a_kdc_proxy_logs_in_with_kerberos_from_it() {
        let (_open, address) = controller();
        let proxy = address.replace("tcp://", "");
        // a domain's short name is enough here, as the proxy knows its domain
        for (domain, username) in [(None, "me@corp.local"), (Some("CORP"), "me")] {
            let kerberos = config_from("server.corp.local", domain, username, &proxy, PLENTY, |_| None).expect("the proxy answers");
            assert_eq!(kerberos.kdc_proxy_url.as_ref().unwrap().as_str(), format!("https://{proxy}/KdcProxy"));
            assert!(offers_kerberos("server.corp.local", domain, username, Some(kerberos)));
        }
    }

    #[test]
    fn an_azure_ad_login_stays_with_ntlm_though_a_kdc_proxy_answers() {
        let (_open, address) = controller();
        let proxy = address.replace("tcp://", "");
        for (domain, username) in [(Some("AzureAD"), "me"), (Some("azuread"), "me"), (None, "me@AzureAD")] {
            assert!(config_from("server.corp.local", domain, username, &proxy, PLENTY, |_| None).is_none(), "{domain:?} {username}");
        }
    }

    #[test]
    fn a_kdc_proxy_that_doesnt_answer_leaves_the_domain_controller_to_ask() {
        let (closed, gone) = controller();
        drop(closed);
        let (_open, address) = controller();
        let found = Url::parse(&address).unwrap();
        let kerberos = config_from("server.corp.local", None, "me@corp.local", &gone.replace("tcp://", ""), PLENTY, move |_| Some(found.clone()));
        assert_eq!(kerberos.unwrap().kdc_proxy_url.unwrap().as_str(), address);
    }

    #[test]
    fn a_kdc_proxy_is_a_name_or_an_https_address() {
        let address = |proxy| proxy_address(proxy).map(String::from);
        assert_eq!(address(" rdg.corp.com ").as_deref(), Some("https://rdg.corp.com/KdcProxy"));
        assert_eq!(address("rdg.corp.com:8443").as_deref(), Some("https://rdg.corp.com:8443/KdcProxy"));
        assert_eq!(address("https://kdc.corp.com/other").as_deref(), Some("https://kdc.corp.com/other"));
        assert_eq!(address("http://kdc.corp.com/KdcProxy"), None);
        assert_eq!(address(""), None);
        assert_eq!(proxy_name("https://kdc.corp.com:8443/KdcProxy").as_deref(), Some("kdc.corp.com:8443"));
    }

    /// IronRDP's own web client, as its engine makes it, asks a stand-in for the proxy on this computer: without TLS
    /// built in, it fails before it connects. The stand-in hangs up after the first bytes, as a broken proxy would.
    #[test]
    fn the_kdc_proxy_is_asked_over_tls_and_its_failure_leaves_ntlm() {
        use std::io::{Read, Write};

        use sspi::network_client::NetworkProtocol;

        let (listener, address) = controller();
        let first = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut first = [0; 1];
            stream.read_exact(&mut first).unwrap();
            first[0]
        });
        let url = proxy_address(&address.replace("tcp://", "")).unwrap();
        let request = sspi::NetworkRequest { protocol: NetworkProtocol::Https, url, data: vec![1, 2, 3] };
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let mut client = ironrdp_tokio::reqwest::ReqwestNetworkClient::new();
        let error = runtime.block_on(client.send_request(&request)).expect_err("the stand-in hung up");
        assert!(kerberos_failed(&error), "{error}");
        // a client that never connected has left the stand-in waiting: something that isn't TLS ends it
        if let Ok(mut stream) = TcpStream::connect(address.trim_start_matches("tcp://")) {
            let _ = stream.write_all(&[0]);
        }
        assert_eq!(first.join().unwrap(), 0x16, "the start of a TLS handshake");
    }

    #[test]
    fn only_a_failure_of_kerberos_itself_is_worth_another_login() {
        let failure = |e: sspi::Error| kerberos_failed(&ConnectorError::new("CredSSP", ConnectorErrorKind::Credssp(e)));
        assert!(failure(sspi::Error::new(ErrorKind::UnknownCredentials, "server not found in Kerberos database")));
        assert!(failure(sspi::Error::new(ErrorKind::TimeSkew, "clock skew too great")));
        // the controller went away meanwhile, as IronRDP's network client says it
        let gone = sspi::Error::new(ErrorKind::NoAuthenticatingAuthority, "connection refused");
        let gone = ConnectorError::new("failed to send KDC request over TCP", ConnectorErrorKind::Custom).with_source(gone);
        assert!(kerberos_failed(&gone));

        // a wrong password, an expired one, and the remote computer's own refusal: once is enough
        assert!(!failure(sspi::Error::new(ErrorKind::KdcInvalidRequest, "pre-authentication information was invalid")));
        assert!(!failure(sspi::Error::new(ErrorKind::InvalidParameter, "password has expired")));
        let refused = sspi::Error::new_with_nstatus(ErrorKind::UnknownCredentials, "refused", NStatusCode::LOGON_FAILURE);
        assert!(!failure(refused));
        assert!(!kerberos_failed(&std::io::Error::from(std::io::ErrorKind::ConnectionRefused)));
    }
}
