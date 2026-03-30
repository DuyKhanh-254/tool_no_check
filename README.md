# Privacy Guard for Activity Signals

Safe Manifest V3 Chrome extension:

- Blocks a set of common tracker domains with `declarativeNetRequest`
- Shows when a page registers listeners such as `visibilitychange`, `blur`, `focus`, and `pagehide`
- Records when a page calls `document.hasFocus()`
- Supports a global on or off switch
- Lets the user hide the in-page warning panel

Intentional limits:

- This extension does **not** spoof user activity state
- This extension does **not** alter `document.hidden`, `document.visibilityState`, or `document.hasFocus()` to mislead websites
- This extension focuses on transparency and tracker reduction only

## Load in Chrome

1. Open `chrome://extensions`
2. Turn on `Developer mode`
3. Click `Load unpacked`
4. Select Folder has this file

## Usage

1. Turn on `Protection` to enable tracker blocking and page monitoring
2. Turn on `In-page panel` to show warnings directly on pages
3. Open the extension popup to inspect the current tab
4. Use `Clear tab log` to reset the temporary state for the current tab

## Technical notes

- `Blocked requests this session` uses `declarativeNetRequest.onRuleMatchedDebug`, which works best for unpacked extensions
- Some sites may use monitoring methods beyond listeners or `document.hasFocus()`, so the popup only reports what the extension can currently observe
