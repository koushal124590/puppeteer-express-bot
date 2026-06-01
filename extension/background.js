let isSharing = false;
let sessionCode = null;
let targetTabId = null;

// Ensure offscreen document exists
async function setupOffscreenDocument(path) {
  const offscreenUrl = chrome.runtime.getURL(path);
  try {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    if (existingContexts.length > 0) return;
  } catch(e) {
    console.warn("getContexts failed:", e);
  }

  try {
    await chrome.offscreen.createDocument({
      url: path,
      reasons: ['USER_MEDIA', 'WEB_RTC'],
      justification: 'Capture screen and stream via WebRTC',
    });
  } catch(e) {
    if (!e.message.includes('already exists')) throw e;
  }
}

let tabWidth = 0;
let tabHeight = 0;

async function updateDimensions() {
  if (!targetTabId) return;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      func: () => ({ w: window.innerWidth, h: window.innerHeight })
    });
    if (results && results[0] && results[0].result) {
      tabWidth = results[0].result.w;
      tabHeight = results[0].result.h;
      return;
    }
  } catch (e) {}

  try {
    const tab = await chrome.tabs.get(targetTabId);
    if (tab.width && tab.height) {
      tabWidth = tab.width;
      tabHeight = tab.height - 140;
      return;
    }
  } catch (e) {}

  if (tabWidth === 0) { tabWidth = 1280; tabHeight = 720; }
}

// Inject content script (only once per page load thanks to guard in content.js)
async function injectContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId },
      files: ['content.js']
    });
  } catch(e) {
    console.warn("Content script injection failed:", e.message);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId === targetTabId && changeInfo.status === 'complete') {
    updateDimensions();
    if (isSharing) injectContentScript(tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'GET_STATE') {
    sendResponse({ isSharing, code: sessionCode });
    return true;
  }

  if (message.type === 'START_SHARE') {
    startSharing(message.tabId, message.customCode).then(sendResponse).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true;
  }

  if (message.type === 'STOP_SHARE') {
    stopSharing();
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'CODE_GENERATED') {
    sessionCode = message.code;
    return false;
  }

  if (message.type === 'GUEST_INPUT' && isSharing && targetTabId) {
    handleGuestInput(message.payload);
    return false;
  }

  if (message.type === 'CONTENT_SCRIPT_READY') {
    return false;
  }

  if (message.type === 'REQUEST_NEW_STREAM_ID') {
    if (isSharing && targetTabId) {
      chrome.tabCapture.getMediaStreamId({ targetTabId }, (id) => { sendResponse(id); });
      return true;
    }
    sendResponse(null);
    return false;
  }
});

async function startSharing(tabId, customCode) {
  if (isSharing) {
    stopSharing();
    await new Promise(r => setTimeout(r, 500));
  }
  
  targetTabId = tabId;
  sessionCode = null;

  // 1. GET STREAM ID IMMEDIATELY
  const streamId = await new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId }, (id) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
  });

  // 2. Inject content script for input
  await injectContentScript(targetTabId);

  // 3. Get dimensions
  await updateDimensions();

  // 4. Setup Offscreen Document
  await setupOffscreenDocument('offscreen.html');

  // 5. Wait until offscreen is ready
  let offscreenReady = false;
  for (let i = 0; i < 50; i++) {
    try {
      const isReady = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ target: 'offscreen', type: 'ping' }, (response) => {
          if (chrome.runtime.lastError) resolve(false);
          else resolve(response === 'pong');
        });
      });
      if (isReady) { offscreenReady = true; break; }
    } catch (e) {}
    await new Promise(r => setTimeout(r, 100));
  }

  if (!offscreenReady) throw new Error("Could not connect to recording engine.");

  isSharing = true;

  chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'start-streaming',
    streamId: streamId,
    customCode: customCode || null
  });

  // Wait for code
  let waitCount = 0;
  let offscreenError = null;
  const listener = (msg) => { if (msg.type === 'OFFSCREEN_ERROR') offscreenError = msg.error; };
  chrome.runtime.onMessage.addListener(listener);

  while (!sessionCode && !offscreenError && waitCount < 200) {
    await new Promise(r => setTimeout(r, 100));
    waitCount++;
  }
  chrome.runtime.onMessage.removeListener(listener);

  if (offscreenError) { stopSharing(); throw new Error("Offscreen error: " + offscreenError); }
  if (!sessionCode) { stopSharing(); throw new Error("Timeout waiting for signaling server."); }

  return { success: true, code: sessionCode };
}

function stopSharing() {
  isSharing = false;
  sessionCode = null;
  targetTabId = null;
  try { chrome.offscreen.closeDocument(() => { chrome.runtime.lastError; }); } catch(e) {}
}

async function handleGuestInput(data) {
  if (!targetTabId || !isSharing) return;

  try {
    const x = Math.round(data.xPct * tabWidth);
    const y = Math.round(data.yPct * tabHeight);

    await chrome.tabs.sendMessage(targetTabId, {
      type: 'DISPATCH_INPUT',
      payload: { ...data, x, y }
    });
  } catch (err) {
    console.warn("Input dispatch failed:", err.message);
    if (err.message.includes('Receiving end does not exist') || err.message.includes('Could not establish connection')) {
      await injectContentScript(targetTabId);
    }
  }
}

// Clean up if tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === targetTabId) stopSharing();
});

// Periodic dimension refresh
setInterval(() => {
  if (isSharing && targetTabId) updateDimensions();
}, 30000);
