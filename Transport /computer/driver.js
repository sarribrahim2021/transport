const message = document.getElementById("driver-message");
const offerContainer = document.getElementById("driver-offers");
const tripContainer = document.getElementById("driver-trips");
const earningsMetricsContainer = document.getElementById("driver-earnings-metrics");
const historyContainer = document.getElementById("driver-history");
const verificationSection = document.getElementById("driver-verification-section");
const verificationForm = document.getElementById("driver-verification-form");
const verificationStatus = document.getElementById("driver-verification-status");
const availabilityButton = document.getElementById("driver-availability-toggle");
const availabilityStatus = document.getElementById("driver-availability-status");
let locationWatchId = null;
let lastLocationSentAt = 0;
let knownOfferIds = new Set();
let refreshing = false;
let currentDriver = null;
let driverOperationsStarted = false;
let availabilitySaving = false;
let hasActiveDriverTrip = false;
let verificationPollTimer = null;
let driverRefreshTimer = null;
let cameraStream = null;
let profilePhotoDataUrl = null;
let selfieCaptureDataUrl = null;

async function api(url, options = {}) {
  const headers = { Accept: "application/json", ...options.headers };
  if (options.body) headers["Content-Type"] = "application/json";
  const response = await fetch(url, { ...options, headers });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result;
}

function showMessage(text, success = false) {
  message.textContent = text;
  message.classList.toggle("success", success);
}

function updateAvailabilityControl() {
  const approved = currentDriver?.driverVerificationStatus === "approved";
  const online = currentDriver?.isOnline === true;
  document.getElementById("driver-availability-copy").textContent = approved
    ? online
      ? "You are online and sharing your location."
      : "You are offline and not sharing your location."
    : "Complete photo verification before going online";
  availabilityStatus.textContent = !approved
    ? "Admin approval is required before going online."
    : online
      ? hasActiveDriverTrip
        ? "Location sharing is on for your active trip. Finish the trip before going offline."
        : "You are online. Your live location is shared while this portal is open."
      : hasActiveDriverTrip
        ? "You have an active trip. Go online to share your location with the rider."
        : "You are offline. Go online when you are ready to receive nearby ride requests.";
  document.getElementById("location-status").textContent = !approved
    ? "Admin approval is required before sharing your location."
    : online
      ? "Your live location is shared while you are online."
      : hasActiveDriverTrip
        ? "Go online to share your location during the active trip."
        : "You are offline. Go online to receive nearby requests.";
  availabilityButton.textContent = online ? "Go offline" : "Go online";
  availabilityButton.setAttribute("aria-pressed", String(online));
  availabilityButton.disabled =
    !approved ||
    availabilitySaving ||
    (online && hasActiveDriverTrip);
}

function notifyDriverApproval() {
  const text = "Admin approved your driver registration. You can now view and accept nearby active ride requests.";
  showMessage(text, true);
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification("Driver registration approved", {
        body: "You can now view and accept nearby active ride requests in your driver portal.",
      });
    } catch (error) {
      console.error("Driver approval desktop notification failed:", error.message);
    }
  }
}

function stopCamera() {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  document.getElementById("driver-camera").srcObject = null;
  document.getElementById("driver-camera").hidden = true;
  document.getElementById("capture-driver-selfie").disabled = true;
}

function updateVerificationPanel(user) {
  const status = user.driverVerificationStatus || "not_submitted";
  verificationSection.hidden = status === "approved";
  document.getElementById("driver-workspace").hidden = status !== "approved";
  updateAvailabilityControl();
  verificationForm.hidden = status === "pending_review" || status === "approved";
  if (status === "pending_review") {
    verificationStatus.textContent = "Your photos are awaiting admin review. Ride offers and location sharing stay disabled until approval.";
  } else if (status === "rejected") {
    verificationStatus.textContent =
      `The photos were not approved. ${user.driverVerificationReviewNote || "Please submit a new clear profile photo and live selfie."}`;
  } else if (status === "approved") {
    verificationStatus.textContent = "Your driver photos were approved.";
  } else {
    verificationStatus.textContent = "Submit your profile photo and a live selfie to request admin review.";
  }
}

function blobToJpegDataUrl(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("The image could not be prepared. Try another photo."));
        return;
      }
      if (blob.size > 2 * 1024 * 1024) {
        reject(new Error("The prepared image exceeds the 2 MB limit. Use a smaller image."));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("The image could not be read."));
      reader.readAsDataURL(blob);
    }, "image/jpeg", 0.84);
  });
}

async function prepareProfilePhoto(file) {
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP profile photo.");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Choose a profile photo smaller than 10 MB.");
  }
  const bitmap = await createImageBitmap(file);
  if (bitmap.width < 320 || bitmap.height < 320) {
    bitmap.close();
    throw new Error("Choose a clearer photo at least 320 by 320 pixels.");
  }
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return blobToJpegDataUrl(canvas);
}

function updateVerificationSubmitState() {
  const consent = document.getElementById("driver-verification-consent").checked;
  document.getElementById("submit-driver-verification").disabled =
    !profilePhotoDataUrl || !selfieCaptureDataUrl || !consent;
}

function button(text, action) {
  const control = document.createElement("button");
  control.className = "secondary-button";
  control.type = "button";
  control.textContent = text;
  control.addEventListener("click", action);
  return control;
}

function renderOffers(offers) {
  offerContainer.replaceChildren();
  const currentIds = new Set(offers.map((offer) => offer.id));
  for (const offer of offers) {
    if (!knownOfferIds.has(offer.id) && "Notification" in window && Notification.permission === "granted") {
      new Notification("New nearby ride", { body: `${offer.pickup} → ${offer.destination}` });
    }
    const card = document.createElement("article");
    card.className = "booking-card";
    const heading = document.createElement("h3");
    heading.textContent = `${offer.rideName} · ${offer.distanceKm} km away`;
    const route = document.createElement("p");
    route.textContent = `${offer.pickup} → ${offer.destination}`;
    const summary = document.createElement("p");
    summary.textContent = `${offer.passengers} passenger(s) · ${offer.estimatedKm} km · ${offer.currency} ${offer.estimatedFare}`;
    const expiry = document.createElement("small");
    expiry.textContent = `Offer expires ${new Date(offer.expiresAt).toLocaleTimeString()}`;
    const respond = async (action) => {
      try {
        await api(`/api/driver/offers/${encodeURIComponent(offer.id)}/respond`, {
          method: "POST",
          body: JSON.stringify({ action }),
        });
        await refresh();
      } catch (error) {
        showMessage(error.message);
        await refresh();
      }
    };
    card.append(heading, route, summary, expiry, button("Accept ride", () => void respond("accept")), button("Decline", () => void respond("decline")));
    offerContainer.append(card);
  }
  if (!offers.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = currentDriver?.isOnline
      ? "No nearby active ride requests right now. Keep this page open while you are online."
      : "You are offline. Go online to share your location and receive nearby ride requests.";
    offerContainer.append(empty);
  }
  knownOfferIds = currentIds;
}

function renderTrips(bookings) {
  hasActiveDriverTrip = bookings.some(
    (booking) => !["completed", "cancelled"].includes(booking.status),
  );
  updateAvailabilityControl();
  tripContainer.replaceChildren();
  for (const booking of bookings) {
    const card = document.createElement("article");
    card.className = "booking-card";
    const heading = document.createElement("h3");
    heading.textContent = `${booking.rideName} · ${booking.status.replaceAll("_", " ")}`;
    const ref = document.createElement("small");
    ref.textContent = `Booking ${booking.id}`;
    const route = document.createElement("p");
    route.textContent = `${booking.pickup} → ${booking.destination}`;
    const rider = document.createElement("p");
    rider.textContent = booking.customer
      ? `Rider: ${booking.customer.name} · ${booking.customer.phone}`
      : "Rider contact will be available after assignment.";
    card.append(heading, ref, route, rider);
    if (booking.riderLocation) {
      const location = document.createElement("p");
      location.textContent =
        `Rider shared location · updated ${formatTripCompletion(booking.riderLocation.updatedAt)}`;
      const locationLink = document.createElement("a");
      locationLink.href =
        `https://www.google.com/maps?q=${booking.riderLocation.lat},${booking.riderLocation.lng}`;
      locationLink.target = "_blank";
      locationLink.rel = "noopener noreferrer";
      locationLink.textContent = "Open rider’s latest shared location";
      card.append(location, locationLink);
    }
    if (booking.status === "assigned") {
      card.append(button("Accept assignment", () => void tripAction(booking.id, "accept")));
    } else if (booking.status === "accepted") {
      card.append(button("Confirm arrival at pickup", () => void tripAction(booking.id, "arrived")));
    } else if (booking.status === "arrived_pickup") {
      card.append(button("Start trip", () => void tripAction(booking.id, "start")));
    } else if (booking.status === "in_progress") {
      const input = document.createElement("input");
      input.type = "number";
      input.min = "0.1";
      input.max = "1000";
      input.step = "0.1";
      input.placeholder = "Actual trip km";
      input.setAttribute("aria-label", "Actual trip distance in kilometres");
      card.append(input, button("Finish trip", () => void finishTrip(booking.id, input)));
    }
    tripContainer.append(card);
  }
  if (!bookings.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No trips have been assigned to you.";
    tripContainer.append(empty);
  }
}

function formatDriverAmount(currency, amount) {
  return `${currency || "GMD"} ${amount.toLocaleString("en-GM", {
    maximumFractionDigits: 2,
  })}`;
}

function formatTripCompletion(value) {
  if (!value) return "Completion time unavailable";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Completion time unavailable";
  return new Intl.DateTimeFormat("en-GM", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Banjul",
  }).format(date);
}

function renderDriverHistory(bookings) {
  const completed = bookings.filter((booking) => booking.status === "completed");
  const recordedShare = completed.reduce(
    (total, booking) => total + (Number.isFinite(booking.driverShare) ? booking.driverShare : 0),
    0,
  );
  const awaitingConfirmation = bookings.filter(
    (booking) => booking.status === "awaiting_rider_confirmation",
  ).length;
  const metrics = [
    ["Trips completed", String(completed.length)],
    ["Driver share recorded", formatDriverAmount("GMD", recordedShare)],
    ["Awaiting rider confirmation", String(awaitingConfirmation)],
  ];
  earningsMetricsContainer.replaceChildren();
  for (const [label, value] of metrics) {
    const item = document.createElement("article");
    item.className = "metric-card";
    const caption = document.createElement("small");
    caption.textContent = label;
    const amount = document.createElement("strong");
    amount.textContent = value;
    item.append(caption, amount);
    earningsMetricsContainer.append(item);
  }

  historyContainer.replaceChildren();
  const latestTrips = [...completed]
    .sort((a, b) => {
      const aTime = Date.parse(a.completedAt || a.createdAt);
      const bTime = Date.parse(b.completedAt || b.createdAt);
      return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
    })
    .slice(0, 20);
  for (const booking of latestTrips) {
    const card = document.createElement("article");
    card.className = "booking-card";
    const heading = document.createElement("h3");
    heading.textContent = `${booking.pickup} → ${booking.destination}`;
    const reference = document.createElement("small");
    reference.textContent = `Completed ${formatTripCompletion(booking.completedAt)} · Booking ${booking.id}`;
    const fare = document.createElement("p");
    fare.textContent = `Actual distance: ${Number.isFinite(booking.actualKm) ? `${booking.actualKm} km` : "not recorded"} · Fare: ${
      Number.isFinite(booking.finalFare)
        ? formatDriverAmount(booking.currency, booking.finalFare)
        : "not recorded"
    }`;
    const share = document.createElement("p");
    share.textContent = `Your recorded share: ${
      Number.isFinite(booking.driverShare)
        ? formatDriverAmount(booking.currency, booking.driverShare)
        : "not recorded"
    }`;
    const payment = document.createElement("small");
    payment.textContent = `Payment: ${booking.paymentMethod || "unknown"} · ${String(booking.paymentStatus || "unknown").replaceAll("_", " ")}`;
    card.append(heading, reference, fare, share, payment);
    historyContainer.append(card);
  }

  if (completed.length > latestTrips.length) {
    const note = document.createElement("p");
    note.className = "empty-state";
    note.textContent = `Showing the 20 most recent of ${completed.length} completed trips.`;
    historyContainer.append(note);
  } else if (!completed.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Completed trips and recorded driver shares will appear here after a trip is completed.";
    historyContainer.append(empty);
  }
}

async function tripAction(id, action) {
  try {
    await api(`/api/driver/bookings/${encodeURIComponent(id)}/action`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    showMessage("Trip status updated.", true);
    await refresh();
  } catch (error) {
    showMessage(error.message);
  }
}

async function finishTrip(id, input) {
  const actualKm = Number(input.value);
  if (!Number.isFinite(actualKm) || actualKm <= 0 || actualKm > 1000) {
    showMessage("Enter actual trip distance greater than 0 and no more than 1000 km.");
    return;
  }
  try {
    await api(`/api/bookings/${encodeURIComponent(id)}/complete`, {
      method: "POST",
      body: JSON.stringify({ actualKm }),
    });
    showMessage("Trip distance saved. The rider must confirm completion.", true);
    await refresh();
  } catch (error) {
    showMessage(error.message);
  }
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const [offers, trips] = await Promise.all([
      api("/api/driver/offers"),
      api("/api/account/bookings"),
    ]);
    renderOffers(offers.offers);
    renderTrips(trips.bookings.filter((booking) => booking.status !== "completed"));
    renderDriverHistory(trips.bookings);
  } catch (error) {
    showMessage(error.message);
  } finally {
    refreshing = false;
  }
}

function sendLocation(position) {
  if (!currentDriver?.isOnline) return;
  document.getElementById("location-status").textContent = "Your live location is shared while you are online.";
  if (Date.now() - lastLocationSentAt < 12000) return;
  lastLocationSentAt = Date.now();
  void api("/api/driver/location", {
    method: "POST",
    body: JSON.stringify({
      location: {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      },
    }),
  }).then(() => refresh()).catch((error) => showMessage(error.message));
}

function getCurrentLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This browser does not support location sharing."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000,
    });
  });
}

function getLocationErrorMessage(error) {
  if (error.code === 1) return "Allow location access to go online and receive nearby ride requests.";
  if (error.code === 2) return "Your current location is unavailable. Check your device location settings and try again.";
  if (error.code === 3) return "Finding your location timed out. Try again when GPS reception improves.";
  return error.message || "Your current location could not be read.";
}

function startLocationSharing() {
  if (locationWatchId !== null) return;
  if (!navigator.geolocation) {
    showMessage("This browser does not support location sharing.");
    return;
  }
  try {
    locationWatchId = navigator.geolocation.watchPosition(
      sendLocation,
      (error) => {
        document.getElementById("location-status").textContent =
          `Location update unavailable: ${getLocationErrorMessage(error)}`;
        if (error.code === 1) {
          showMessage("Location permission was revoked. Go offline if you no longer want to receive ride offers.");
        }
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 },
    );
  } catch (error) {
    showMessage(`Location sharing could not start: ${error.message}`);
  }
}

function stopLocationSharing() {
  if (locationWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(locationWatchId);
  }
  locationWatchId = null;
}

async function toggleDriverAvailability() {
  if (!currentDriver || availabilitySaving) return;
  const online = currentDriver.isOnline !== true;
  availabilitySaving = true;
  updateAvailabilityControl();
  if (!online) stopLocationSharing();
  try {
    let location;
    if (online) {
      let position;
      try {
        position = await getCurrentLocation();
      } catch (error) {
        throw new Error(getLocationErrorMessage(error));
      }
      location = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
    }
    const result = await api("/api/driver/availability", {
      method: "POST",
      body: JSON.stringify({ online, location }),
    });
    currentDriver = { ...currentDriver, isOnline: result.isOnline };
    if (currentDriver.isOnline) {
      lastLocationSentAt = Date.now();
      startLocationSharing();
      showMessage("You are online and will receive nearby ride requests.", true);
    } else {
      stopLocationSharing();
      lastLocationSentAt = 0;
      document.getElementById("location-status").textContent = "You are offline. Your live location is no longer shared.";
      showMessage("You are offline. New ride offers and location sharing are stopped.", true);
    }
    updateAvailabilityControl();
    await refresh();
  } catch (error) {
    if (currentDriver.isOnline) startLocationSharing();
    showMessage(error.message);
  } finally {
    availabilitySaving = false;
    updateAvailabilityControl();
  }
}

document.getElementById("driver-profile-photo").addEventListener("change", async (event) => {
  const file = event.currentTarget.files[0];
  profilePhotoDataUrl = null;
  document.getElementById("driver-profile-preview").hidden = true;
  updateVerificationSubmitState();
  if (!file) return;
  try {
    profilePhotoDataUrl = await prepareProfilePhoto(file);
    const preview = document.getElementById("driver-profile-preview");
    preview.src = profilePhotoDataUrl;
    preview.hidden = false;
    showMessage("Profile photo prepared. Make sure it clearly shows only you.", true);
  } catch (error) {
    event.currentTarget.value = "";
    showMessage(error.message);
  }
  updateVerificationSubmitState();
});

document.getElementById("start-driver-camera").addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    showMessage("Camera capture requires browser camera support and a secure connection.");
    return;
  }
  try {
    stopCamera();
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "user" } },
      audio: false,
    });
    const video = document.getElementById("driver-camera");
    video.srcObject = cameraStream;
    video.hidden = false;
    await video.play();
    document.getElementById("capture-driver-selfie").disabled = false;
    showMessage("Camera is on. Center your face, then capture the live selfie.");
  } catch (error) {
    stopCamera();
    showMessage(
      error.name === "NotAllowedError"
        ? "Camera permission is needed to capture the verification selfie."
        : "The camera could not be started. Check browser permissions and try again.",
    );
  }
});

document.getElementById("capture-driver-selfie").addEventListener("click", async () => {
  const video = document.getElementById("driver-camera");
  if (!video.videoWidth || !video.videoHeight) {
    showMessage("Wait for the camera image to appear, then capture again.");
    return;
  }
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  try {
    selfieCaptureDataUrl = await blobToJpegDataUrl(canvas);
    const preview = document.getElementById("driver-selfie-preview");
    preview.src = selfieCaptureDataUrl;
    preview.hidden = false;
    stopCamera();
    showMessage("Live selfie captured. It will only be kept while admin review is pending.", true);
  } catch (error) {
    selfieCaptureDataUrl = null;
    showMessage(error.message);
  }
  updateVerificationSubmitState();
});

document.getElementById("driver-verification-consent").addEventListener("change", updateVerificationSubmitState);
verificationForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!profilePhotoDataUrl || !selfieCaptureDataUrl) {
    showMessage("Choose a profile photo and capture a live selfie first.");
    return;
  }
  const submitButton = document.getElementById("submit-driver-verification");
  submitButton.disabled = true;
  try {
    const result = await api("/api/driver/verification", {
      method: "POST",
      body: JSON.stringify({
        profilePhoto: profilePhotoDataUrl,
        selfieCapture: selfieCaptureDataUrl,
        consent: document.getElementById("driver-verification-consent").checked,
      }),
    });
    stopCamera();
    verificationForm.reset();
    profilePhotoDataUrl = null;
    selfieCaptureDataUrl = null;
    document.getElementById("driver-profile-preview").hidden = true;
    document.getElementById("driver-selfie-preview").hidden = true;
    currentDriver = result.user;
    updateVerificationPanel(currentDriver);
    showMessage("Photos submitted. Offers and location sharing remain disabled until admin review.", true);
  } catch (error) {
    showMessage(error.message);
  } finally {
    updateVerificationSubmitState();
  }
});

function startDriverOperations() {
  if (driverOperationsStarted) return;
  driverOperationsStarted = true;
  document.getElementById("driver-workspace").hidden = false;
  updateAvailabilityControl();
  if (currentDriver?.isOnline) startLocationSharing();
  void refresh();
  driverRefreshTimer = window.setInterval(() => void refresh(), 8000);
}

async function checkDriverVerificationStatus() {
  if (driverOperationsStarted) return;
  try {
    const { user } = await api("/api/auth/me");
    currentDriver = user;
    updateVerificationPanel(user);
    if (user.driverVerificationStatus === "approved") {
      window.clearInterval(verificationPollTimer);
      verificationPollTimer = null;
      notifyDriverApproval();
      startDriverOperations();
    }
  } catch (error) {
    showMessage(error.message);
  }
}

availabilityButton.addEventListener("click", () => void toggleDriverAvailability());

document.getElementById("notification-button").addEventListener("click", async () => {
  if (!("Notification" in window)) {
    showMessage("This browser does not support desktop notifications.");
    return;
  }
  const permission = await Notification.requestPermission();
  showMessage(permission === "granted" ? "Ride alerts enabled for this browser." : "Alerts were not enabled.");
});

document.getElementById("driver-logout").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } finally {
    window.location.assign("/login.html");
  }
});

async function start() {
  try {
    const { user } = await api("/api/auth/me");
    if (user.role !== "driver") {
      window.location.replace(user.role === "admin" ? "/dashboard.html" : "/");
      return;
    }
    currentDriver = user;
    document.getElementById("driver-heading").textContent = `Hello, ${user.name}`;
    updateVerificationPanel(user);
    if (user.driverVerificationStatus === "approved") {
      notifyDriverApproval();
      startDriverOperations();
    } else {
      verificationPollTimer = window.setInterval(() => void checkDriverVerificationStatus(), 15000);
    }
  } catch {
    window.location.replace("/login.html");
  }
}

window.addEventListener("pagehide", () => {
  stopLocationSharing();
  if (verificationPollTimer !== null) window.clearInterval(verificationPollTimer);
  if (driverRefreshTimer !== null) window.clearInterval(driverRefreshTimer);
  stopCamera();
});
void start();
