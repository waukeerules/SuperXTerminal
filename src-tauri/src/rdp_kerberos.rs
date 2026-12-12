//! Kerberos for Remote Desktop's login (NLA). IronRDP logs in with NTLM alone unless it's told to use Kerberos, and
//! a domain can refuse NTLM (the policy "Restrict NTLM: Incoming NTLM traffic"), where Microsoft's client gets in.
//!
//! Logins that work with NTLM must go on working, and IronRDP goes back to NTLM by itself only when the remote computer
//! chooses it. So a domain controller is looked for and tried here first ([`config`]), as IronRDP would wait for one
//! that can't be reached (a VPN that's off, an RD Gateway) without a limit; and when Kerberos fails all the same, for a
//! reason of its own ([`kerberos_failed`]), rdp.rs connects once more with NTLM.

use std::error::Error;
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::sync::mpsc;
use std::time::Duration;

use ironrdp_connector::credssp::KerberosConfig;
use ironrdp_connector::sspi::{self, ErrorKind};

/// How long finding and reaching a domain controller may hold up the connection, the DNS lookup included
const LIMIT: Duration = Duration::from_secs(3);
/// The port a domain controller answers Kerberos on, where its address names none
const KERBEROS_PORT: u16 = 88;

/// What IronRDP needs to log in with Kerberos, when `host` and the login are ones it can work for and the domain has a
/// controller that answers; None for NTLM.
pub fn config(host: &str, domain: Option<&str>, username: &str) -> Option<KerberosConfig> {
    config_from(host, domain, username, LIMIT, |realm| sspi::detect_kdc_url(realm).map(String::from))
}

/// [`config`], with `find` giving the address of a domain's controller ("tcp://dc.corp.local:88")
fn config_from(
    host: &str,
    domain: Option<&str>,
    username: &str,
    limit: Duration,
    find: impl Fn(&str) -> Option<String> + Send + 'static,
) -> Option<KerberosConfig> {
    let realm = realm(host, domain, username)?;
    let Some(controller) = answering_controller(realm.clone(), limit, find) else {
        crate::applog::info(format!("Remote Desktop to {host}: no domain controller of {realm} answers, so it logs in with NTLM"));
        return None;
    };
    crate::applog::info(format!("Remote Desktop to {host} logs in with Kerberos, from {controller}"));
    // the address found is given, so IronRDP uses the controller that answered rather than looking again
    KerberosConfig::new(Some(controller), "SuperXTerminal".into()).ok()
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
        cause = error.source();
    }
    false
}

/// The Kerberos realm (the domain's DNS name in capitals) to log in to, or None where Kerberos can't work: a computer
/// given by its IP address (Kerberos knows computers by name), a local account, or a domain's short name ("CORP"),
/// which DNS has no controllers under, so that looking would only hold up every such login.
fn realm(host: &str, domain: Option<&str>, username: &str) -> Option<String> {
    if host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok() {
        return None;
    }
    let domain = domain.or_else(|| username.rsplit_once('@').map(|(_, domain)| domain))?;
    domain.contains('.').then(|| domain.to_uppercase())
}

/// The address `find` gives for the realm's controller, if it takes a connection within `limit`. On a thread of its
/// own, as the system's DNS lookup has no limit to set: one that's still waiting is left to end by itself.
fn answering_controller(
    realm: String,
    limit: Duration,
    find: impl Fn(&str) -> Option<String> + Send + 'static,
) -> Option<String> {
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tell.send(find(&realm).filter(|address| answers(address, limit)));
    });
    told.recv_timeout(limit).ok().flatten()
}

/// Whether the controller at `address` takes a TCP connection. One offered over UDP alone doesn't count: IronRDP
/// sends those from 127.0.0.1, which reaches no other computer.
fn answers(address: &str, limit: Duration) -> bool {
    let Some(place) = address.strip_prefix("tcp://") else { return false };
    let place = place.trim_end_matches('/');
    let with_port = if place.rsplit_once(':').is_some_and(|(_, port)| port.parse::<u16>().is_ok()) {
        place.to_string()
    } else {
        format!("{place}:{KERBEROS_PORT}")
    };
    let Ok(mut addresses) = with_port.to_socket_addrs() else { return false };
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
             domain's full name (user@corp.local), and the domain controller must be reachable from here. ({error})"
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
        config_from(host, domain, username, PLENTY, move |_| controller.clone())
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
            Some("tcp://127.0.0.1:88".into())
        });
        assert_eq!(found, None);
        drop(done);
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
