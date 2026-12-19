const form = document.querySelector("#key-form");
const providerInputs = {
  nvidia: document.querySelector("#nvidia-keys"),
  openai: document.querySelector("#openai-keys"),
  google: document.querySelector("#google-keys"),
  freellmapi: document.querySelector("#freellmapi-keys"),
  omniroute: document.querySelector("#omniroute-keys"),
};
const saveButton = document.querySelector("#save");
const clearButton = document.querySelector("#clear");
const statusText = document.querySelector("#status");

function showStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.classList.toggle("error", isError);
}

function setBusy(busy) {
  saveButton.disabled = busy;
  clearButton.disabled = busy;
}

async function showSavedKeyStatus() {
  const result = await window.assistantDesktop.getKeyStatus();
  clearButton.disabled = !result.configured;
  if (!result.available) showStatus("Windows secure storage is unavailable on this account.", true);
  else if (result.count) showStatus(`${result.count} saved NVIDIA API key${result.count === 1 ? "" : "s"} configured.`);
  else if (result.configured) showStatus("NVIDIA API keys are configured in the environment.");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setBusy(true);
  showStatus("Saving keys securely and restarting the API…");
  try {
    const keys = Object.fromEntries(Object.entries(providerInputs).map(([name, input]) => [name, input.value]));
    const result = await window.assistantDesktop.saveProviderKeys(keys);
    showStatus(result.message, !result.ok);
    if (result.ok) {
      for (const input of Object.values(providerInputs)) input.value = "";
      clearButton.disabled = false;
    }
  } catch {
    showStatus("Could not save the key. Check the app log and try again.", true);
  } finally {
    setBusy(false);
  }
});

clearButton.addEventListener("click", async () => {
  setBusy(true);
  showStatus("Removing saved keys and restarting the API…");
  try {
    const result = await window.assistantDesktop.clearKey();
    showStatus(result.message, !result.ok);
    if (result.ok) clearButton.disabled = true;
  } catch {
    showStatus("Could not remove the key. Check the app log and try again.", true);
  } finally {
    setBusy(false);
  }
});

showSavedKeyStatus().catch(() => showStatus("Could not read the saved key status.", true));
