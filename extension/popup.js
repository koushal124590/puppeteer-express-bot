document.addEventListener('DOMContentLoaded', async () => {
  const btnShare = document.getElementById('btn-share');
  const btnStop = document.getElementById('btn-stop');
  const setupSection = document.getElementById('setup-section');
  const codeContainer = document.getElementById('code-container');
  const displayCode = document.getElementById('display-code');
  const errorMsg = document.getElementById('error-msg');
  const shareLink = document.getElementById('share-link');
  const btnCopyCode = document.getElementById('btn-copy-code');
  const btnCopyLink = document.getElementById('btn-copy-link');
  const customCodeInput = document.getElementById('custom-code');

  const BASE_URL = 'https://remote-13595.web.app';

  function showCode(code) {
    setupSection.classList.add('hidden');
    btnStop.classList.remove('hidden');
    codeContainer.classList.remove('hidden');
    displayCode.textContent = code;
    shareLink.value = `${BASE_URL}?code=${code}`;
  }

  // Check current state
  chrome.runtime.sendMessage({ type: 'GET_STATE' }, (state) => {
    if (state && state.isSharing && state.code) {
      showCode(state.code);
    }
  });

  btnShare.addEventListener('click', async () => {
    const customCode = customCodeInput.value.trim();

    // Validate custom code if provided
    if (customCode && !/^\d{6}$/.test(customCode)) {
      errorMsg.textContent = "Code must be exactly 6 digits (0-9).";
      return;
    }

    // Get the active tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      errorMsg.textContent = "Could not identify active tab.";
      return;
    }

    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://')) {
      errorMsg.textContent = "Cannot share this specific page. Try a normal website.";
      return;
    }

    btnShare.textContent = "Starting...";
    btnShare.disabled = true;

    chrome.runtime.sendMessage({ 
      type: 'START_SHARE', 
      tabId: tab.id,
      customCode: customCode || null  // Pass custom code or null for auto-generate
    }, (response) => {
      btnShare.textContent = "🚀 Start Session";
      btnShare.disabled = false;

      if (chrome.runtime.lastError) {
        errorMsg.textContent = "Extension error: " + chrome.runtime.lastError.message;
        return;
      }
      
      if (response && response.success) {
        showCode(response.code);
        errorMsg.textContent = "";
      } else {
        errorMsg.textContent = (response && response.error) || "Failed to start. Try reloading the extension.";
      }
    });
  });

  btnStop.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'STOP_SHARE' }, () => {
      setupSection.classList.remove('hidden');
      btnStop.classList.add('hidden');
      codeContainer.classList.add('hidden');
      displayCode.textContent = "------";
      customCodeInput.value = "";
    });
  });

  // Copy code
  btnCopyCode.addEventListener('click', () => {
    navigator.clipboard.writeText(displayCode.textContent);
    btnCopyCode.textContent = '✓';
    setTimeout(() => { btnCopyCode.textContent = '📋'; }, 1500);
  });

  // Copy link
  btnCopyLink.addEventListener('click', () => {
    navigator.clipboard.writeText(shareLink.value);
    btnCopyLink.textContent = '✓';
    setTimeout(() => { btnCopyLink.textContent = '📋'; }, 1500);
  });
});
