const form = document.getElementById("register-form");
const button = document.getElementById("register-button");
const otpForm = document.getElementById("register-otp-form");
const otpPrompt = document.getElementById("register-otp-prompt");
const otpCode = document.getElementById("register-otp-code");
const verifyButton = document.getElementById("verify-button");
const resendButton = document.getElementById("resend-button");
const changeDetailsButton = document.getElementById("change-details-button");
const message = document.getElementById("register-message");
let challengeId = "";

function showMessage(text, success = false) {
  message.textContent = text;
  message.classList.toggle("success", success);
}

async function requestVerificationCode() {
  button.disabled = true;
  resendButton.disabled = true;
  showMessage("");
  try {
    const response = await fetch("/api/auth/register/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Account creation failed.");
    }
    challengeId = result.challengeId;
    otpPrompt.textContent = `Enter the five-digit code sent to ${result.phone}. It expires in five minutes.`;
    otpCode.value = "";
    form.hidden = true;
    otpForm.hidden = false;
    showMessage("Verification code sent by SMS.", true);
    otpCode.focus();
  } catch (error) {
    showMessage(error.message);
  } finally {
    button.disabled = false;
    resendButton.disabled = false;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await requestVerificationCode();
});

otpForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  verifyButton.disabled = true;
  resendButton.disabled = true;
  showMessage("");
  try {
    const response = await fetch("/api/auth/register/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, code: otpCode.value.trim() }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Phone verification failed.");
    }
    window.location.assign("/c.html");
  } catch (error) {
    showMessage(error.message);
    otpCode.focus();
  } finally {
    verifyButton.disabled = false;
    resendButton.disabled = false;
  }
});

otpCode.addEventListener("input", () => {
  otpCode.value = otpCode.value.replace(/\D/g, "").slice(0, 5);
});

resendButton.addEventListener("click", requestVerificationCode);

changeDetailsButton.addEventListener("click", () => {
  challengeId = "";
  otpForm.hidden = true;
  form.hidden = false;
  showMessage("");
  form.elements.namedItem("phone").focus();
});
