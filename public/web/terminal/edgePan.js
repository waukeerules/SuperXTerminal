/*
 * Edge panning while selecting, for the terminal page (terminal.js) with Wrap Lines off.
 *
 * xterm.js scrolls the view up or down when a selection is dragged above or below it, but it knows nothing of the
 * page's side-to-side pan (terminal.js applyPan), so a selection along a line wider than the tab stopped at the edge.
 * This does the same sideways: while the mouse is held and dragged near or past the left or right edge, the view pans
 * that way on a timer, faster the further past the edge the mouse is, as text editors do. After each step it repeats
 * the last mouse move, so xterm.js extends the selection to the cell now under the mouse.
 *
 * It's given what it needs from terminal.js rather than reaching into it: SpEdgePan.attach({...}), once, at start.
 */
(function () {
    'use strict';

    /** How often the view pans while the mouse is held at an edge, in milliseconds */
    var TICK_MS = 30;
    /** How far inside an edge the panning starts, in cells, so it works with the window against the screen's edge */
    var EDGE_CELLS = 1;
    /** Fastest step, in cells a tick, however far past the edge the mouse goes */
    var MAX_STEP_CELLS = 4;

    /**
     * How far to pan in one tick for the mouse at `x`, in pixels: negative to the left, 0 away from the edges.
     * Within the edge zone it creeps; the step grows with the distance into it and past the edge, up to a limit.
     * @param {number} x the mouse's place across the page
     * @param {number} left the left edge of the part of the terminal that shows
     * @param {number} right its right edge (left of xterm.js's own scroll bar)
     * @param {number} cell width of one cell
     * @returns {number}
     */
    function stepFor(x, left, right, cell) {
        var zone = EDGE_CELLS * cell, max = MAX_STEP_CELLS * cell;
        var into = x > right - zone ? x - (right - zone) : (x < left + zone ? x - (left + zone) : 0);
        if (!into) { return 0; }
        var size = Math.min(max, Math.max(2, Math.abs(into) / 2));
        return into > 0 ? size : -size;
    }

    /**
     * Start watching for a selection dragged to an edge.
     * @param {object} options
     * @param {HTMLElement} options.element the terminal (#terminal), where a press starts a selection
     * @param {function(): boolean} options.active whether the view can pan now (Wrap Lines off, normal screen)
     * @param {function(): number} options.pan how far the view is panned now, in pixels
     * @param {function(number): void} options.applyPan pan the view to this many pixels (clamped by terminal.js)
     * @param {function(): number} options.cellWidth width of one cell, in pixels
     * @param {function(): number} options.visibleWidth width of the part of the terminal that shows, in pixels
     * @param {function(): boolean} options.selecting whether a selection is being made (xterm.js has one)
     */
    function attach(options) {
        /** The press that may start a drag, and the last real mouse move since, while the button is held */
        var down = null, last = null;
        /** Whether the mouse has moved far enough from the press to be a drag: a click near the edge doesn't pan */
        var dragging = false;
        var timer = null;
        /** Set while repeating the last move for xterm.js, so this module doesn't take its own move as the user's */
        var repeating = false;

        function stop() {
            window.clearInterval(timer);
            timer = null;
        }

        function reset() {
            stop();
            down = last = null;
            dragging = false;
        }

        /** One step of panning; stops once the mouse leaves the edge, the selection ends, or the line's end shows */
        function tick() {
            if (!last || !options.active() || !options.selecting()) { stop(); return; }
            var rect = options.element.getBoundingClientRect();
            var step = stepFor(last.clientX, rect.left, rect.left + options.visibleWidth(), options.cellWidth());
            if (!step) { stop(); return; }
            var before = options.pan();
            options.applyPan(before + step);
            if (options.pan() === before) { return; }
            // xterm.js finds the cell from the screen's place on the page, which the pan just moved
            repeating = true;
            try {
                document.dispatchEvent(new MouseEvent('mousemove', {
                    clientX: last.clientX, clientY: last.clientY, screenX: last.screenX, screenY: last.screenY,
                    buttons: 1, altKey: last.altKey, shiftKey: last.shiftKey, ctrlKey: last.ctrlKey, metaKey: last.metaKey,
                    bubbles: true, cancelable: true
                }));
            } finally {
                repeating = false;
            }
        }

        // capture: before xterm.js, which stops the move from going further while it selects
        options.element.addEventListener('mousedown', function (e) {
            reset();
            if (e.button === 0) { down = e; }
        }, true);
        window.addEventListener('mousemove', function (e) {
            if (repeating || !down) { return; }
            if (!(e.buttons & 1)) { reset(); return; }
            last = e;
            if (!dragging) {
                var cell = options.cellWidth();
                dragging = Math.abs(e.clientX - down.clientX) >= cell / 2 || Math.abs(e.clientY - down.clientY) >= cell / 2;
            }
            if (dragging && !timer && options.active()) { timer = window.setInterval(tick, TICK_MS); }
        }, true);
        window.addEventListener('mouseup', reset, true);
        window.addEventListener('blur', reset);
    }

    window.SpEdgePan = { attach: attach, stepFor: stepFor };
})();
