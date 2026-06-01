// Content script injected into the target tab
// GUARD: Prevent multiple injections from stacking listeners
if (window.__nexusContentScriptLoaded) {
    // Already loaded, skip
} else {
    window.__nexusContentScriptLoaded = true;

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.type !== 'DISPATCH_INPUT') return;

        const data = message.payload;

        try {
            if (data.type === 'pointerMove') {
                const x = Math.round(data.x);
                const y = Math.round(data.y);
                const target = document.elementFromPoint(x, y) || document.body;

                target.dispatchEvent(new MouseEvent('mousemove', {
                    clientX: x, clientY: y,
                    bubbles: true, cancelable: true, view: window
                }));

            } else if (data.type === 'pointerDown') {
                const x = Math.round(data.x);
                const y = Math.round(data.y);
                const target = document.elementFromPoint(x, y) || document.body;

                // Focus the element
                if (target.focus) target.focus();

                target.dispatchEvent(new MouseEvent('mousedown', {
                    clientX: x, clientY: y,
                    bubbles: true, cancelable: true, view: window, button: 0
                }));

            } else if (data.type === 'pointerUp') {
                const x = Math.round(data.x);
                const y = Math.round(data.y);
                const target = document.elementFromPoint(x, y) || document.body;

                target.dispatchEvent(new MouseEvent('mouseup', {
                    clientX: x, clientY: y,
                    bubbles: true, cancelable: true, view: window, button: 0
                }));

                // Dispatch click event
                target.dispatchEvent(new MouseEvent('click', {
                    clientX: x, clientY: y,
                    bubbles: true, cancelable: true, view: window, button: 0
                }));

                // ALSO call .click() directly on the element for maximum compatibility
                if (typeof target.click === 'function') target.click();

                // If element is inside a link/button, click that too
                const clickable = target.closest('a, button, [role="button"], input[type="submit"], input[type="button"], label, [onclick]');
                if (clickable && clickable !== target) {
                    clickable.click();
                }

            } else if (data.type === 'scroll') {
                const x = Math.round(data.x);
                const y = Math.round(data.y);
                const target = document.elementFromPoint(x, y) || document.documentElement;

                // Find nearest scrollable ancestor
                let scrollTarget = target;
                while (scrollTarget && scrollTarget !== document.documentElement) {
                    const style = window.getComputedStyle(scrollTarget);
                    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') &&
                        scrollTarget.scrollHeight > scrollTarget.clientHeight) {
                        break;
                    }
                    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') &&
                        scrollTarget.scrollWidth > scrollTarget.clientWidth) {
                        break;
                    }
                    scrollTarget = scrollTarget.parentElement;
                }

                const el = (!scrollTarget || scrollTarget === document.documentElement) ? window : scrollTarget;
                el.scrollBy({ left: data.deltaX || 0, top: data.deltaY || 0 });

            } else if (data.type === 'keyDown') {
                const activeEl = document.activeElement || document.body;
                const isTextInput = (activeEl.tagName === 'INPUT' && activeEl.type !== 'checkbox' && activeEl.type !== 'radio')
                    || activeEl.tagName === 'TEXTAREA'
                    || activeEl.isContentEditable;

                // Printable character into a text field
                if (data.key.length === 1 && isTextInput) {
                    document.execCommand('insertText', false, data.key);
                    return;
                }

                // Backspace
                if (data.key === 'Backspace' && isTextInput) {
                    document.execCommand('delete', false);
                    return;
                }

                // Delete
                if (data.key === 'Delete' && isTextInput) {
                    document.execCommand('forwardDelete', false);
                    return;
                }

                // Enter
                if (data.key === 'Enter') {
                    if (activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable) {
                        document.execCommand('insertLineBreak', false);
                    } else if (activeEl.tagName === 'INPUT') {
                        const form = activeEl.closest('form');
                        if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
                    }
                    activeEl.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'Enter', code: 'Enter', keyCode: 13,
                        bubbles: true, cancelable: true, view: window
                    }));
                    return;
                }

                // All other keys — dispatch keyboard event
                activeEl.dispatchEvent(new KeyboardEvent('keydown', {
                    key: data.key, code: data.code,
                    bubbles: true, cancelable: true, view: window
                }));

            } else if (data.type === 'keyUp') {
                const activeEl = document.activeElement || document.body;
                activeEl.dispatchEvent(new KeyboardEvent('keyup', {
                    key: data.key, code: data.code,
                    bubbles: true, cancelable: true, view: window
                }));
            }
        } catch (e) {
            console.warn('Input dispatch error:', e);
        }
    });

    // Let background know content script is ready
    chrome.runtime.sendMessage({ type: 'CONTENT_SCRIPT_READY' });
}
