/*
 * What a right-click in the terminal does, for the terminal page (terminal.js): open the menu, or, with Paste on
 * Right-Click on, paste as PuTTY does.
 *
 * The menu must stay in reach when the right button pastes, so Ctrl+right-click opens it, as in PuTTY, and so does
 * the Menu key of a Windows keyboard: the browser sends the same contextmenu event for it, without a button.
 *
 * A program that has asked for the mouse (vim, tmux, htop) is sent the click by xterm.js. Pasting as well would type
 * the clipboard into it, where it's taken as commands, so the click is left to the program alone, as PuTTY does.
 */
(function () {
    'use strict';

    /** MouseEvent.button of the right button; the Menu key's event has another */
    var RIGHT = 2;

    /**
     * What a contextmenu event is for: 'menu', 'paste', or 'program' for a click the program in the terminal gets
     * @param {MouseEvent} event
     * @param {boolean} pastes whether Paste on Right-Click is on
     * @param {boolean} mouseTaken whether a program in the terminal has asked for the mouse
     * @param {boolean} mac whether this is a Mac, where xterm.js sends the program a click with Shift too
     * @returns {string}
     */
    function meaning(event, pastes, mouseTaken, mac) {
        // on the Mac Ctrl+click is the right-click of a one-button mouse: it has Ctrl, so it's the menu's
        if (!pastes || event.ctrlKey || event.button !== RIGHT) { return 'menu'; }
        // Shift keeps a click from the program, for the terminal itself
        return mouseTaken && (mac || !event.shiftKey) ? 'program' : 'paste';
    }

    /**
     * Take the terminal's right-clicks.
     * @param {object} options
     * @param {HTMLElement} options.element the terminal (#terminal)
     * @param {function(): boolean} options.pastes whether Paste on Right-Click is on
     * @param {function(): boolean} options.mouseTaken whether a program in the terminal has asked for the mouse
     * @param {function(): void} options.paste paste the clipboard
     * @param {function(number, number): void} options.openMenu open the menu at this place on the page
     */
    function attach(options) {
        var mac = /Mac/.test(navigator.platform);
        options.element.addEventListener('contextmenu', function (e) {
            e.preventDefault();
            var what = meaning(e, options.pastes(), options.mouseTaken(), mac);
            if (what === 'menu') { options.openMenu(e.clientX, e.clientY); }
            if (what === 'paste') { options.paste(); }
        });
    }

    window.SpRightClick = { attach: attach, meaning: meaning };
})();
