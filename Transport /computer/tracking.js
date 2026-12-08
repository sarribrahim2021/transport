const bookingId = new URLSearchParams(window.location.search).get("booking");
const title = document.getElementById("tracking-title");
const copy = document.getElementById("tracking-copy");
const statusLabel = document.getElementById("status-label");
const statusDetail = document.getElementById("status-detail");
const pulse = document.getElementById("search-pulse");
const statusBadge = document.getElementById("trip-status");
const trackingError = document.getElementById("tracking-error");
const mapStatus = document.getElementById("tracking-map-status");
const riderSharingSection = document.getElementById("rider-location-sharing");
const riderSharingButton = document.getElementById("rider-location-toggle");
const riderSharingStatus = document.getElementById("rider-location-share-status");

let refreshInProgress = false;
let refreshTimer = null;
let map;
let mapLoaded = false;
let initialMapBoundsSet = false;
let routeSource;
let pickupMarker;
let destinationMarker;
let driverMarker;
let riderLocationMarker;
let displayedRouteSignature = "";
let riderLocationWatchId = null;
let riderLocationSharing = false;
let riderLocationUploadInProgress = false;
let pendingRiderLocation = null;
let riderLocationUploadTimer = null;
let lastRiderLocationUploadAt = 0;
let remoteRiderLocationShared = false;
let currentRiderLocation = null;
let assignedDriverId = null;
let riderLocationRequestQueue = Promise.resolve();
let riderSharingRequestInProgress = false;

const rideProgress = {
  pending_dispatch: {
    title: "Searching for nearby drivers",
    detail: "We’re checking for available drivers near your pickup and will keep looking automatically.",
    step: "search",
    searching: true,
  },
  offered: {
    title: "A nearby driver has been notified",
    detail: "Your request is with a nearby driver. If they cannot take it, we’ll check the next closest available driver.",
    step: "search",
    searching: true,
  },
  assigned: {
    title: "A driver has been assigned",
    detail: "Your driver is preparing to head to the pickup point.",
    step: "pickup",
  },
  accepted: {
    title: "Your driver accepted",
    detail: "Your driver is getting ready to come to the pickup point.",
    step: "pickup",
  },
  arrived_pickup: {
    title: "Your driver has arrived",
    detail: "Meet your driver at the pickup location.",
    step: "pickup",
  },
  in_progress: {
    title: "You’re on your way",
    detail: "Your trip is in progress.",
    step: "ride",
  },
  awaiting_rider_confirmation: {
    title: "Confirm your trip is complete",
    detail: "Your driver marked the trip complete. Confirm it from My trips.",
    step: "ride",
  },
  completed: {
    title: "Trip completed",
    detail: "This ride is complete. You can book another ride whenever you’re ready.",
    step: "ride",
  },
  cancelled: {
    title: "Booking cancelled",
    detail: "This booking is no longer active.",
    step: "search",
  },
};
const riderLocationShareStatuses = new Set([
  "assigned",
  "accepted",
  "arrived_pickup",
  "in_progress",
]);

function fetchJson(url) {
  return fetch(url).then(async (response) => {
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || "Your ride information could not be loaded.");
      error.status = response.status;
      throw error;
    }
    return result;
  });
}

function queueRiderLocationRequest(sharing, location, keepalive = false) {
  const request = riderLocationRequestQueue.then(async () => {
    const response = await fetch(`/api/account/bookings/${encodeURIComponent(bookingId)}/location`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sharing ? { sharing, location } : { sharing }),
      keepalive,
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || "Live location sharing could not be updated.");
      error.status = response.status;
      throw error;
    }
    return result;
  });
  riderLocationRequestQueue = request.then(
    () => undefined,
    () => undefined,
  );
  return request;
}

function setTrackingError(message, showSignIn = false) {
  trackingError.replaceChildren();
  trackingError.hidden = !message;
  if (!message) return;
  trackingError.append(document.createTextNode(message));
  if (showSignIn) {
    trackingError.append(document.createTextNode(" "));
    const link = document.createElement("a");
    link.href = "/login.html";
    link.textContent = "Sign in";
    trackingError.append(link);
  }
}

function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-GM", { dateStyle: "medium", timeStyle: "short" });
}

function createTrackingMarker(className, label) {
  const element = document.createElement("div");
  element.className = `tracking-marker ${className}`;
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", label);
  return new maplibregl.Marker({ element, anchor: "center" });
}

function initializeMap() {
  if (!window.maplibregl) {
    mapStatus.textContent = "The map library did not load. Your ride status will continue to update below.";
    return;
  }
  map = new maplibregl.Map({
    container: "tracking-map",
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: [-16.65, 13.45],
    zoom: 12,
    attributionControl: false,
  });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
  map.on("error", (event) => {
    if (!mapLoaded) {
      console.warn("Tracking map failed to load:", event.error?.message || event.message);
      mapStatus.textContent = "The map could not load. Your ride status will continue to update below.";
    }
  });
  map.on("load", () => {
    mapLoaded = true;
    map.addSource("tracking-route", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    routeSource = map.getSource("tracking-route");
    map.addLayer({
      id: "tracking-route-line",
      type: "line",
      source: "tracking-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#0b7567", "line-width": 5, "line-opacity": 0.9 },
    });
    if (latestBooking) {
      updateMap(latestBooking);
      updateMapStatus(latestBooking);
    } else {
      mapStatus.textContent = "Map loaded. Driver location appears after they accept.";
    }
  });
}

let latestBooking = null;

function validCoordinate(point) {
  return point &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 && point.lat <= 90 &&
    point.lng >= -180 && point.lng <= 180;
}

function updateRiderLocationMarker(location) {
  currentRiderLocation = location;
  if (!mapLoaded) return;
  if (!validCoordinate(location)) {
    riderLocationMarker?.remove();
    riderLocationMarker = null;
    return;
  }
  if (!riderLocationMarker) {
    riderLocationMarker = createTrackingMarker("rider", "Your live location");
  }
  riderLocationMarker.setLngLat([location.lng, location.lat]).addTo(map);
}

function setRiderShareStatus(message) {
  riderSharingStatus.textContent = message;
}

function canShareRiderLocation(booking) {
  return Boolean(
    booking.driver?.id &&
    riderLocationShareStatuses.has(booking.status),
  );
}

function updateRiderLocationSharingControls(booking) {
  const canShare = canShareRiderLocation(booking);
  const nextDriverId = booking.driver?.id || null;
  if (riderLocationSharing && nextDriverId !== assignedDriverId) {
    stopRiderLocationSharing();
  }
  assignedDriverId = nextDriverId;
  if (!canShare && (riderLocationSharing || remoteRiderLocationShared)) {
    stopRiderLocationSharing();
  }
  riderSharingSection.hidden = !canShare;
  riderSharingButton.disabled = riderSharingRequestInProgress;
  riderSharingButton.textContent = riderLocationSharing
    ? "Stop live location"
    : "Share live location";
  riderSharingButton.setAttribute("aria-pressed", String(riderLocationSharing));
}

function scheduleRiderLocationUpload() {
  if (
    !riderLocationSharing ||
    !pendingRiderLocation ||
    riderLocationUploadTimer !== null ||
    riderLocationUploadInProgress
  ) {
    return;
  }
  const delay = Math.max(0, 10_000 - (Date.now() - lastRiderLocationUploadAt));
  riderLocationUploadTimer = window.setTimeout(() => {
    riderLocationUploadTimer = null;
    void uploadLatestRiderLocation();
  }, delay);
}

async function uploadLatestRiderLocation() {
  if (!riderLocationSharing || !pendingRiderLocation || riderLocationUploadInProgress) return;
  const location = pendingRiderLocation;
  pendingRiderLocation = null;
  riderLocationUploadInProgress = true;
  try {
    const result = await queueRiderLocationRequest(true, location);
    remoteRiderLocationShared = true;
    lastRiderLocationUploadAt = Date.now();
    setRiderShareStatus(
      `Your location is shared with your assigned driver${result.updatedAt ? ` · updated ${formatTime(result.updatedAt)}` : ""}.`,
    );
  } catch (error) {
    console.error("Rider location upload failed:", error.message);
    pendingRiderLocation = location;
    setRiderShareStatus(`${error.message} We’ll retry when your location updates.`);
    if ([401, 403, 404, 409].includes(error.status)) {
      stopRiderLocationSharing();
    }
  } finally {
    riderLocationUploadInProgress = false;
    scheduleRiderLocationUpload();
  }
}

function stopRiderLocationSharing({ notifyServer = true, keepalive = false } = {}) {
  const shouldClearServerLocation =
    notifyServer && (riderLocationSharing || remoteRiderLocationShared);
  riderLocationSharing = false;
  pendingRiderLocation = null;
  if (riderLocationWatchId !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(riderLocationWatchId);
  }
  riderLocationWatchId = null;
  if (riderLocationUploadTimer !== null) {
    window.clearTimeout(riderLocationUploadTimer);
    riderLocationUploadTimer = null;
  }
  updateRiderLocationMarker(null);
  riderSharingButton.textContent = "Share live location";
  riderSharingButton.setAttribute("aria-pressed", "false");

  if (shouldClearServerLocation) {
    riderSharingRequestInProgress = !keepalive;
    riderSharingButton.disabled = !keepalive;
    setRiderShareStatus("Stopping live location sharing…");
    void queueRiderLocationRequest(false, null, keepalive)
      .then(() => {
        remoteRiderLocationShared = false;
        if (!keepalive) setRiderShareStatus("Live location sharing is off.");
      })
      .catch((error) => {
        console.error("Rider location stop request failed:", error.message);
        setRiderShareStatus(`Sharing could not be stopped on the server: ${error.message}`);
      })
      .finally(() => {
        riderSharingRequestInProgress = false;
        riderSharingButton.disabled = false;
      });
  } else {
    riderSharingButton.disabled = false;
    if (!riderSharingRequestInProgress) setRiderShareStatus("Live location sharing is off.");
  }
}

function startRiderLocationSharing() {
  if (!navigator.geolocation) {
    setRiderShareStatus("This browser does not support live location sharing.");
    return;
  }
  riderLocationSharing = true;
  riderSharingButton.disabled = false;
  riderSharingButton.textContent = "Stop live location";
  riderSharingButton.setAttribute("aria-pressed", "true");
  setRiderShareStatus("Requesting location permission…");
  try {
    riderLocationWatchId = navigator.geolocation.watchPosition(
      (position) => {
        const location = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
        };
        updateRiderLocationMarker(location);
        if (latestBooking) updateMapStatus(latestBooking);
        pendingRiderLocation = location;
        setRiderShareStatus("Updating your live location for your assigned driver…");
        scheduleRiderLocationUpload();
      },
      (error) => {
        const messages = {
          1: "Location permission was denied. Enable it in your browser settings to share your live location.",
          2: "Your location is unavailable. Check your device location settings and try again.",
          3: "Finding your location timed out. Keep sharing on and wait for another GPS update.",
        };
        setRiderShareStatus(messages[error.code] || "Your live location could not be read.");
        if (error.code === 1) stopRiderLocationSharing();
      },
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 },
    );
  } catch (error) {
    console.error("Rider location sharing could not start:", error.message);
    stopRiderLocationSharing({ notifyServer: false });
    setRiderShareStatus(`Live location sharing could not start: ${error.message}`);
  }
}

function toggleRiderLocationSharing() {
  if (riderSharingRequestInProgress) return;
  if (riderLocationSharing) {
    stopRiderLocationSharing();
  } else {
    startRiderLocationSharing();
  }
}

function updateMap(booking) {
  if (!mapLoaded || !validCoordinate(booking.pickupLocation) || !validCoordinate(booking.destinationLocation)) {
    return;
  }
  const pickup = booking.pickupLocation;
  const destination = booking.destinationLocation;
  const routeSignature = `${pickup.lat},${pickup.lng}:${destination.lat},${destination.lng}`;
  if (routeSignature !== displayedRouteSignature) {
    displayedRouteSignature = routeSignature;
    routeSource.setData({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [[pickup.lng, pickup.lat], [destination.lng, destination.lat]],
        },
      }],
    });
    void loadRoadRoute(pickup, destination, routeSignature);
  }

  if (!pickupMarker) {
    pickupMarker = createTrackingMarker("pickup", "Trip pickup location");
    destinationMarker = createTrackingMarker("destination", "Trip destination");
  }
  pickupMarker.setLngLat([pickup.lng, pickup.lat]).addTo(map);
  destinationMarker.setLngLat([destination.lng, destination.lat]).addTo(map);

  const driverLocation = booking.driver?.location;
  if (validCoordinate(driverLocation)) {
    if (!driverMarker) driverMarker = createTrackingMarker("driver", "Driver’s latest shared location");
    driverMarker.setLngLat([driverLocation.lng, driverLocation.lat]).addTo(map);
  } else if (driverMarker) {
    driverMarker.remove();
    driverMarker = null;
  }

  if (validCoordinate(currentRiderLocation)) {
    if (!riderLocationMarker) riderLocationMarker = createTrackingMarker("rider", "Your live location");
    riderLocationMarker
      .setLngLat([currentRiderLocation.lng, currentRiderLocation.lat])
      .addTo(map);
  } else if (riderLocationMarker) {
    riderLocationMarker.remove();
    riderLocationMarker = null;
  }

  if (!initialMapBoundsSet) {
    const bounds = new maplibregl.LngLatBounds(
      [pickup.lng, pickup.lat],
      [destination.lng, destination.lat],
    );
    if (validCoordinate(driverLocation)) bounds.extend([driverLocation.lng, driverLocation.lat]);
    if (validCoordinate(currentRiderLocation)) {
      bounds.extend([currentRiderLocation.lng, currentRiderLocation.lat]);
    }
    map.fitBounds(bounds, { padding: 64, maxZoom: 14, duration: 0 });
    initialMapBoundsSet = true;
  }
}

function updateMapStatus(booking) {
  if (currentRiderLocation && booking.driver?.location) {
    mapStatus.textContent = "The map shows your live location, your route, and your driver’s latest shared location.";
  } else if (currentRiderLocation) {
    mapStatus.textContent = "The map shows your route and the live location you are sharing with your assigned driver.";
  } else if (booking.driver?.location) {
    mapStatus.textContent = "The map shows your route and your driver’s latest shared location.";
  } else if (booking.driver) {
    mapStatus.textContent = "Your driver has accepted. Their location will appear when it is shared.";
  } else {
    mapStatus.textContent = "Pickup and destination are shown on the map. Driver location appears after they accept.";
  }
}

async function loadRoadRoute(pickup, destination, routeSignature) {
  const url =
    `https://router.project-osrm.org/route/v1/driving/${pickup.lng},${pickup.lat};` +
    `${destination.lng},${destination.lat}?overview=simplified&geometries=geojson&steps=false`;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Routing service returned HTTP ${response.status}.`);
    const result = await response.json();
    const coordinates = result.routes?.[0]?.geometry?.coordinates;
    if (
      result.code !== "Ok" ||
      !Array.isArray(coordinates) ||
      coordinates.length < 2 ||
      routeSignature !== displayedRouteSignature
    ) {
      throw new Error("Road directions are not available for this route.");
    }
    routeSource.setData({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates },
      }],
    });
  } catch (error) {
    console.warn("Tracking road route unavailable:", error.message);
  } finally {
    window.clearTimeout(timeout);
  }
}

function renderBooking(booking) {
  latestBooking = booking;
  const scheduledSearchLater = booking.status === "pending_dispatch" &&
    booking.scheduledAt &&
    new Date(booking.scheduledAt).getTime() > Date.now() + 10 * 60 * 1000;
  const progress = scheduledSearchLater
    ? {
        title: "Ride scheduled",
        detail: "We’ll start looking for available nearby drivers closer to your pickup time.",
        step: "search",
      }
    : rideProgress[booking.status] || {
        title: "Ride status updated",
        detail: "Your booking is active. Check back for the latest ride information.",
        step: "search",
      };
  title.textContent = progress.title;
  copy.textContent = progress.detail;
  statusLabel.textContent = progress.title;
  statusDetail.textContent = booking.scheduledAt
    ? `Pickup scheduled for ${formatTime(booking.scheduledAt)}.`
    : progress.detail;
  statusBadge.textContent = booking.status.replaceAll("_", " ");
  pulse.classList.toggle("searching", Boolean(progress.searching));
  pulse.classList.toggle("confirmed", !progress.searching && !["completed", "cancelled"].includes(booking.status));
  pulse.hidden = ["completed", "cancelled"].includes(booking.status);
  document.querySelectorAll(".tracking-steps li").forEach((item) => {
    const activeStep = item.dataset.step === progress.step;
    const pastStep =
      progress.step === "pickup" && item.dataset.step === "search" ||
      progress.step === "ride" && ["search", "pickup"].includes(item.dataset.step);
    item.classList.toggle("current", activeStep);
    item.classList.toggle("done", pastStep);
  });

  document.getElementById("trip-reference").textContent = `Booking ${booking.id}`;
  document.getElementById("trip-pickup").textContent = booking.pickup;
  document.getElementById("trip-destination").textContent = booking.destination;
  const fare = booking.finalFare ?? booking.estimatedFare;
  const fareText = Number.isFinite(fare)
    ? `${booking.currency} ${new Intl.NumberFormat("en-GM", { maximumFractionDigits: 0 }).format(fare)}`
    : "";
  const pickupTime = booking.scheduledAt ? ` · ${formatTime(booking.scheduledAt)}` : "";
  document.getElementById("trip-meta").textContent =
    `${booking.rideName} · ${booking.passengers} ${booking.passengers === 1 ? "passenger" : "passengers"} · ${booking.estimatedKm.toFixed(1)} km${fareText ? ` · Estimated ${fareText}` : ""}${pickupTime}`;

  const driverDetails = document.getElementById("driver-details");
  if (booking.driver) {
    driverDetails.hidden = false;
    document.getElementById("driver-summary").textContent =
      `${booking.driver.name}${booking.driver.vehicleType ? ` · ${booking.driver.vehicleType}` : ""}${booking.driver.vehicleRegistration ? ` · ${booking.driver.vehicleRegistration}` : ""}`;
    document.getElementById("driver-location-status").textContent = booking.driver.location
      ? `Live location shared${formatTime(booking.driver.locationUpdatedAt) ? ` · updated ${formatTime(booking.driver.locationUpdatedAt)}` : ""}.`
      : "Your driver’s location is not currently being shared.";
  } else {
    driverDetails.hidden = true;
  }

  updateRiderLocationSharingControls(booking);
  updateMapStatus(booking);
  updateMap(booking);
  if (["completed", "cancelled"].includes(booking.status) && refreshTimer !== null) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

async function refreshBooking() {
  if (!bookingId || refreshInProgress || document.visibilityState === "hidden") return;
  refreshInProgress = true;
  try {
    const session = await fetchJson("/api/auth/me");
    if (session.user?.role !== "rider") {
      setTrackingError("Sign in with the rider account used for this booking to track it.", true);
      return;
    }
    const result = await fetchJson("/api/account/bookings");
    const booking = result.bookings.find((item) => item.id === bookingId);
    if (!booking) {
      setTrackingError("This booking could not be found in your rider account.");
      return;
    }
    setTrackingError("");
    renderBooking(booking);
  } catch (error) {
    console.error("Ride tracking refresh failed:", error.message);
    setTrackingError(`${error.message} We’ll try again automatically.`, error.status === 401);
  } finally {
    refreshInProgress = false;
  }
}

if (!bookingId) {
  setTrackingError("A booking reference is missing. Open your trip from My trips.");
} else {
  initializeMap();
  void refreshBooking();
  refreshTimer = window.setInterval(() => void refreshBooking(), 8000);
}

riderSharingButton.addEventListener("click", toggleRiderLocationSharing);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void refreshBooking();
});
window.addEventListener("pagehide", () => {
  if (refreshTimer !== null) window.clearInterval(refreshTimer);
  stopRiderLocationSharing({ notifyServer: true, keepalive: true });
  map?.remove();
});
