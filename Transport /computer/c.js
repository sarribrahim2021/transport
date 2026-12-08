const ridePrices = {
  mini: { name: "Go Standard", ratePerKm: 150, capacity: 4 },
  comfort: { name: "Go Comfort", ratePerKm: 150, capacity: 4 },
  xl: { name: "Go XL", ratePerKm: 150, capacity: 6 },
};

const defaultPickup = {
  lat: 13.4545,
  lng: -16.5793,
  address: "Banjul Ferry Terminal, Banjul",
};
const defaultDestination = {
  lat: 13.4432,
  lng: -16.7225,
  address: "Kololi, The Gambia",
};

const pickupInput = document.getElementById("pickup");
const destinationInput = document.getElementById("destination");
const locationMessage = document.getElementById("location-message");
const mapStatus = document.getElementById("map-status");
const scheduleInput = document.getElementById("pickup-time");
const scheduleInputWrap = document.getElementById("schedule-input-wrap");
const passengerCount = document.getElementById("passenger-count");
const passengerMinus = document.getElementById("passenger-minus");
const passengerPlus = document.getElementById("passenger-plus");
const promoInput = document.getElementById("promo-code");
const promoMessage = document.getElementById("promo-message");
const applyPromoButton = document.getElementById("apply-promo");
const dialog = document.getElementById("app-dialog");
const bookButton = document.getElementById("book-button");

let selectedRide = "mini";
let passengers = 1;
let scheduled = false;
let promoApplied = false;
let waveConfigured = false;
let ratePerKm = 150;
let currentRouteKm = null;
let currentRouteSummary = "";
let activeBooking = null;
let signedInUser = null;
let dialogAction = null;
let bookingSaving = false;
let geolocationWatchId = null;
let routeRequestId = 0;
let roadRouteTimer = null;
let routeAbortController = null;
let nextGeocodeAt = 0;
let mapSelectionMode = "destination";
let pickupLocation = { ...defaultPickup };
let destinationLocation = { ...defaultDestination };
const geocodeCache = new Map();
const locationSearchStates = {
  pickup: {
    list: document.getElementById("pickup-suggestions"),
    timer: null,
    controller: null,
    requestId: 0,
    pendingQuery: "",
    pendingPromise: null,
    resultsQuery: "",
    results: [],
  },
  destination: {
    list: document.getElementById("destination-suggestions"),
    timer: null,
    controller: null,
    requestId: 0,
    pendingQuery: "",
    pendingPromise: null,
    resultsQuery: "",
    results: [],
  },
};
let map;
let pickupMarker;
let destinationMarker;
let currentLocationMarker;
let currentLocation = null;
let mapHasLoaded = false;

const bookingUrl = new URL(window.location.href);
if (bookingUrl.searchParams.has("fresh")) {
  bookingUrl.searchParams.delete("fresh");
  window.history.replaceState(
    {},
    "",
    `${bookingUrl.pathname}${bookingUrl.search}${bookingUrl.hash}`,
  );
}

function formatDalasi(amount) {
  return `D ${new Intl.NumberFormat("en-GM", { maximumFractionDigits: 0 }).format(amount)}`;
}

function getLocalDateTime(date) {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function currentMaxPassengers() {
  return ridePrices[selectedRide].capacity;
}

function updateFare() {
  const hasRoute = Number.isFinite(currentRouteKm) && currentRouteKm > 0;
  const billedKm = hasRoute ? Math.round(currentRouteKm * 10) / 10 : 0;
  const baseFare = hasRoute ? Math.round(billedKm * ratePerKm) : 0;
  const discount = promoApplied ? 30 : 0;
  const total = hasRoute ? Math.max(0, baseFare - discount) : 0;
  const formattedTotal = formatDalasi(total);

  document.getElementById("fare-total").textContent = hasRoute ? formattedTotal : "D —";
  document.getElementById("button-fare").textContent = hasRoute ? formattedTotal : "D —";
  document.getElementById("fare-base").textContent = hasRoute ? formatDalasi(baseFare) : "D —";
  document.getElementById("fare-discount").textContent = `−${formatDalasi(discount)}`;
  document.getElementById("fare-breakdown").hidden = !promoApplied;
  document.getElementById("fare-note").textContent = hasRoute
    ? `Estimate: ${billedKm.toFixed(1)} km × ${formatDalasi(ratePerKm)}/km. Final fare uses the actual trip kilometres.`
    : "A road route is required to calculate the estimated fare.";
  document.querySelectorAll(".ride-price").forEach((price) => {
    price.textContent = hasRoute ? formatDalasi(Math.round(billedKm * ratePerKm)) : "D —";
  });
  document.getElementById("rate-summary").textContent =
    `Trip rate: ${formatDalasi(ratePerKm)} per kilometre · GMD`;
  const tripInProgress = activeBooking && activeBooking.status !== "completed";
  const accountCannotBook = signedInUser && signedInUser.role !== "rider";
  bookButton.disabled =
    bookingSaving
    || Boolean(tripInProgress)
    || Boolean(accountCannotBook)
    || Boolean(signedInUser && !hasRoute);
  if (!bookingSaving) {
    bookButton.querySelector("span").textContent =
      tripInProgress
        ? "Trip in progress"
        : accountCannotBook
          ? "Rider account required"
          : signedInUser
            ? "Confirm ride"
            : "Sign in to book";
  }
  document.getElementById("footer-ride-name").textContent = ridePrices[selectedRide].name;
}

function updatePassengerControls() {
  passengerCount.textContent = String(passengers);
  passengerMinus.disabled = passengers <= 1;
  passengerPlus.disabled = passengers >= currentMaxPassengers();
}

function setScheduleChoice(shouldSchedule) {
  scheduled = shouldSchedule;
  const nowOption = document.getElementById("now-option");
  const laterOption = document.getElementById("later-option");

  nowOption.classList.toggle("active", !scheduled);
  laterOption.classList.toggle("active", scheduled);
  nowOption.setAttribute("aria-pressed", String(!scheduled));
  laterOption.setAttribute("aria-pressed", String(scheduled));
  scheduleInputWrap.hidden = !scheduled;

  if (scheduled && !scheduleInput.value) {
    scheduleInput.value = getLocalDateTime(new Date(Date.now() + 60 * 60 * 1000));
  }
  if (scheduled) {
    scheduleInput.min = getLocalDateTime(new Date(Date.now() + 5 * 60 * 1000));
  }

  document.getElementById("footer-time").textContent = scheduled ? "Scheduled ride" : "Ride now";
}

function openDialog({
  title,
  message,
  details = [],
  help = false,
  primaryLabel,
  onPrimary = null,
  secondaryLabel,
  secondaryHref = "/register.html",
}) {
  document.getElementById("dialog-title").textContent = title;
  document.getElementById("dialog-message").textContent = message;
  document.getElementById("dialog-symbol").textContent = help ? "?" : "✓";
  document.getElementById("dialog-symbol").classList.toggle("is-help", help);
  document.getElementById("dialog-details").replaceChildren(
    ...details.map((detail) => {
      const line = document.createElement("div");
      line.textContent = detail;
      return line;
    }),
  );
  document.getElementById("dialog-primary").textContent =
    primaryLabel || (help ? "Got it" : "Done");
  const secondaryLink = document.getElementById("dialog-secondary");
  secondaryLink.hidden = !secondaryLabel;
  secondaryLink.textContent = secondaryLabel || "";
  secondaryLink.href = secondaryHref;
  dialogAction = onPrimary;

  if (!dialog.open) {
    dialog.showModal();
  }
}

function normalizedSearchQuery(query) {
  return query.trim().replace(/\s+/g, " ").toLowerCase();
}

async function searchPlaces(query, signal) {
  const cacheKey = normalizedSearchQuery(query);
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  const startAt = Math.max(Date.now(), nextGeocodeAt);
  nextGeocodeAt = startAt + 1100;
  const waitMs = startAt - Date.now();
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  if (signal?.aborted) {
    throw new DOMException("Location search cancelled.", "AbortError");
  }

  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", `${query}, The Gambia`);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("countrycodes", "gm");
  url.searchParams.set("limit", "5");
  const requestController = new AbortController();
  let timedOut = false;
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    requestController.abort();
  }, 6000);
  const abortRequest = () => requestController.abort();
  signal?.addEventListener("abort", abortRequest, { once: true });

  let places;
  try {
    const response = await fetch(url, {
      headers: { "Accept-Language": "en" },
      signal: requestController.signal,
    });
    if (!response.ok) {
      throw new Error(`OpenStreetMap search returned HTTP ${response.status}.`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) {
      throw new Error("OpenStreetMap returned an unexpected search result.");
    }
    places = data
      .map((item) => ({
        label: item.display_name,
        lat: Number(item.lat),
        lng: Number(item.lon),
      }))
      .filter((place) =>
        typeof place.label === "string" &&
        Number.isFinite(place.lat) &&
        Number.isFinite(place.lng),
      );
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    if (timedOut) {
      throw new Error("Place search timed out.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abortRequest);
  }

  geocodeCache.set(cacheKey, places);
  return places;
}

function cancelLocationSearch(kind) {
  const state = locationSearchStates[kind];
  if (state.timer !== null) {
    window.clearTimeout(state.timer);
    state.timer = null;
  }
  state.requestId += 1;
  state.controller?.abort();
  state.controller = null;
  state.pendingQuery = "";
  state.pendingPromise = null;
  state.resultsQuery = "";
  state.results = [];
  state.list.replaceChildren();
  state.list.hidden = true;
  (kind === "pickup" ? pickupInput : destinationInput).setAttribute("aria-expanded", "false");
}

function showLocationSearchMessage(kind, message) {
  const state = locationSearchStates[kind];
  const messageNode = document.createElement("p");
  messageNode.className = "location-search-message";
  messageNode.setAttribute("role", "status");
  messageNode.textContent = message;
  state.list.replaceChildren(messageNode);
  state.list.hidden = false;
  (kind === "pickup" ? pickupInput : destinationInput).setAttribute("aria-expanded", "true");
}

function selectPlace(kind, place) {
  const input = kind === "pickup" ? pickupInput : destinationInput;
  const address = place.label.slice(0, 160);
  const selectedLocation = { lat: place.lat, lng: place.lng, address };
  input.value = address;
  if (kind === "pickup") {
    pickupLocation = selectedLocation;
  } else {
    destinationLocation = selectedLocation;
  }
  cancelLocationSearch(kind);
  locationMessage.textContent = `${kind === "pickup" ? "Pickup" : "Destination"} selected.`;
  updateMapMarkers();
}

function renderLocationSuggestions(kind, places) {
  const state = locationSearchStates[kind];
  if (places.length === 0) {
    showLocationSearchMessage(kind, "No places found. Try another name or tap the map.");
    return;
  }

  state.list.replaceChildren();
  for (const place of places) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "location-suggestion";
    option.setAttribute("role", "option");
    option.textContent = place.label;
    option.addEventListener("pointerdown", (event) => event.preventDefault());
    option.addEventListener("click", () => selectPlace(kind, place));
    state.list.append(option);
  }
  state.list.hidden = false;
  (kind === "pickup" ? pickupInput : destinationInput).setAttribute("aria-expanded", "true");
}

async function loadLocationSuggestions(kind, query, requestId) {
  const state = locationSearchStates[kind];
  const controller = new AbortController();
  state.controller = controller;
  state.pendingQuery = normalizedSearchQuery(query);
  state.resultsQuery = "";
  showLocationSearchMessage(kind, "Searching places in The Gambia…");
  state.pendingPromise = searchPlaces(query, controller.signal);

  try {
    const places = await state.pendingPromise;
    if (requestId !== state.requestId || controller.signal.aborted) {
      return;
    }
    state.results = places;
    state.resultsQuery = normalizedSearchQuery(query);
    renderLocationSuggestions(kind, places);
  } catch (error) {
    if (controller.signal.aborted || requestId !== state.requestId) {
      return;
    }
    console.warn("Place suggestions unavailable:", error.message);
    showLocationSearchMessage(kind, `${error.message} You can still select a point on the map.`);
  } finally {
    if (state.controller === controller) {
      state.controller = null;
      state.pendingQuery = "";
      state.pendingPromise = null;
    }
  }
}

function handleLocationInput(kind) {
  const input = kind === "pickup" ? pickupInput : destinationInput;
  const currentLocation = kind === "pickup" ? pickupLocation : destinationLocation;
  const state = locationSearchStates[kind];
  const query = input.value.trim();

  if (state.timer !== null) {
    window.clearTimeout(state.timer);
    state.timer = null;
  }
  state.requestId += 1;
  state.controller?.abort();
  state.controller = null;
  state.pendingQuery = "";
  state.pendingPromise = null;
  state.resultsQuery = "";
  state.results = [];

  if (query === currentLocation?.address || query.length < 3) {
    state.list.replaceChildren();
    state.list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    return;
  }

  const requestId = state.requestId;
  showLocationSearchMessage(kind, "Searching places in The Gambia…");
  state.timer = window.setTimeout(() => {
    state.timer = null;
    void loadLocationSuggestions(kind, query, requestId);
  }, 400);
}

function setRouteGeometry(coordinates) {
  const source = map?.getSource("trip-route");
  if (!source) return;
  source.setData({
    type: "Feature",
    properties: {},
    geometry: { type: "LineString", coordinates },
  });
}

function fitMapToRoute(coordinates, camera = {}) {
  if (!map || coordinates.length === 0) return;
  const bounds = new maplibregl.LngLatBounds(coordinates[0], coordinates[0]);
  coordinates.slice(1).forEach((coordinate) => bounds.extend(coordinate));
  map.fitBounds(bounds, {
    padding: { top: 54, right: 62, bottom: 54, left: 62 },
    maxZoom: 14,
    duration: 450,
    pitch: camera.pitch ?? map.getPitch(),
    bearing: camera.bearing ?? map.getBearing(),
  });
}

function createMapMarker(className, label) {
  const element = document.createElement("div");
  element.className = `map-marker ${className}`;
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", label);
  return new maplibregl.Marker({ element, anchor: "center" });
}

function updateCurrentLocationMarker() {
  if (!mapHasLoaded || !currentLocation) return;
  const coordinates = [currentLocation.lng, currentLocation.lat];
  if (!currentLocationMarker) {
    currentLocationMarker = createMapMarker("current-location-marker", "Your current location")
      .setLngLat(coordinates)
      .addTo(map);
  } else {
    currentLocationMarker.setLngLat(coordinates);
  }
  document.getElementById("center-location").disabled = false;
}

function updateMapMarkers({ fit = true } = {}) {
  if (!mapHasLoaded || !pickupLocation || !destinationLocation) {
    return;
  }

  routeRequestId += 1;
  routeAbortController?.abort();
  routeAbortController = null;
  if (roadRouteTimer !== null) {
    window.clearTimeout(roadRouteTimer);
    roadRouteTimer = null;
  }
  currentRouteKm = null;
  currentRouteSummary = "";
  updateFare();
  const pickupCoordinates = [pickupLocation.lng, pickupLocation.lat];
  const destinationCoordinates = [destinationLocation.lng, destinationLocation.lat];
  pickupMarker?.setLngLat(pickupCoordinates);
  destinationMarker?.setLngLat(destinationCoordinates);
  setRouteGeometry([pickupCoordinates, destinationCoordinates]);
  if (fit) fitMapToRoute([pickupCoordinates, destinationCoordinates]);
  mapStatus.textContent = "Updating road directions…";
  document.getElementById("retry-route").hidden = true;
  roadRouteTimer = window.setTimeout(() => {
    roadRouteTimer = null;
    void updateRoadRoute();
  }, 250);
}

async function updateRoadRoute() {
  if (!pickupLocation || !destinationLocation || !map?.getSource("trip-route")) {
    return;
  }

  const requestId = ++routeRequestId;
  const controller = new AbortController();
  routeAbortController = controller;
  const timeoutId = window.setTimeout(() => controller.abort(), 7000);
  const url =
    `https://router.project-osrm.org/route/v1/driving/` +
    `${pickupLocation.lng},${pickupLocation.lat};` +
    `${destinationLocation.lng},${destinationLocation.lat}` +
    "?overview=simplified&geometries=geojson&steps=false";

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Routing service returned HTTP ${response.status}.`);
    }

    const data = await response.json();
    const route = data.routes?.[0];
    if (requestId !== routeRequestId) return;
    if (!route) {
      currentRouteKm = null;
      currentRouteSummary = "No drivable route was found between these points. Choose different pins or retry.";
      mapStatus.textContent = currentRouteSummary;
      document.getElementById("retry-route").hidden = false;
      updateFare();
      return;
    }

    setRouteGeometry(route.geometry.coordinates);
    fitMapToRoute(route.geometry.coordinates);
    const distance = (route.distance / 1000).toFixed(1);
    const duration = Math.max(1, Math.round(route.duration / 60));
    currentRouteKm = Number(distance);
    currentRouteSummary = `${distance} km · about ${duration} min by road. No live traffic data.`;
    mapStatus.textContent = currentRouteSummary;
    document.getElementById("retry-route").hidden = true;
    updateFare();
  } catch (error) {
    if (requestId !== routeRequestId) {
      return;
    }
    console.warn("Road route unavailable:", error.message);
    currentRouteKm = null;
    currentRouteSummary = controller.signal.aborted
      ? "Road directions timed out. Try again or select new map pins."
      : "Road directions are unavailable. Try again or select new map pins.";
    mapStatus.textContent = currentRouteSummary;
    document.getElementById("retry-route").hidden = false;
    updateFare();
  } finally {
    window.clearTimeout(timeoutId);
    if (routeAbortController === controller) {
      routeAbortController = null;
    }
  }
}

function setMapSelectionMode(kind) {
  if (activeBooking && activeBooking.status !== "completed") {
    locationMessage.textContent = "The original booked route is locked until trip closeout.";
    return;
  }
  mapSelectionMode = kind;
  cancelLocationSearch("pickup");
  cancelLocationSearch("destination");
  document.getElementById("set-pickup-pin").setAttribute("aria-pressed", String(kind === "pickup"));
  document.getElementById("set-destination-pin").setAttribute("aria-pressed", String(kind === "destination"));
  document.getElementById("trip-map").classList.toggle("selecting-pickup", kind === "pickup");
  document.getElementById("trip-map").classList.toggle("selecting-destination", kind === "destination");
  mapStatus.textContent = `Tap the map to set the ${kind}.`;
}

function initializeMap() {
  if (!window.maplibregl) {
    mapStatus.textContent = "The map library did not load. Check your internet connection and reload.";
    return;
  }

  map = new maplibregl.Map({
    container: "trip-map",
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: [-16.65, 13.45],
    zoom: 12,
    pitch: 0,
    maxPitch: 62,
    scrollZoom: false,
    attributionControl: false,
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

  map.on("error", (event) => {
    if (mapHasLoaded) return;
    console.warn("Map failed to load:", event.error?.message || event.message);
    mapStatus.textContent = "The map could not load. Check your connection or use the address fields instead.";
  });

  map.on("load", () => {
    mapHasLoaded = true;
    map.addSource("trip-route", {
      type: "geojson",
      data: {
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [
            [pickupLocation.lng, pickupLocation.lat],
            [destinationLocation.lng, destinationLocation.lat],
          ],
        },
      },
    });
    map.addLayer({
      id: "trip-route-outline",
      type: "line",
      source: "trip-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-width": 10, "line-opacity": 0.9 },
    });
    map.addLayer({
      id: "trip-route-line",
      type: "line",
      source: "trip-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#0b7567", "line-width": 5, "line-opacity": 0.96 },
    });

    pickupMarker = createMapMarker("pickup-map-marker", "Pickup")
      .setLngLat([pickupLocation.lng, pickupLocation.lat])
      .addTo(map);
    destinationMarker = createMapMarker("destination-map-marker", "Destination")
      .setLngLat([destinationLocation.lng, destinationLocation.lat])
      .addTo(map);
    updateCurrentLocationMarker();
    map.fitBounds(
      new maplibregl.LngLatBounds(
        [pickupLocation.lng, pickupLocation.lat],
        [destinationLocation.lng, destinationLocation.lat],
      ),
      { padding: 62, maxZoom: 14 },
    );
    setMapSelectionMode(mapSelectionMode);

    map.on("click", (event) => {
      if (activeBooking && activeBooking.status !== "completed") {
        locationMessage.textContent = "The original booked route is locked until trip completion.";
        return;
      }
      const selectedLocation = {
        lat: event.lngLat.lat,
        lng: event.lngLat.lng,
        address: `Map pin (${mapSelectionMode}), The Gambia`,
      };
      if (mapSelectionMode === "pickup") {
        pickupLocation = selectedLocation;
        pickupInput.value = selectedLocation.address;
        cancelLocationSearch("pickup");
      } else {
        destinationLocation = selectedLocation;
        destinationInput.value = selectedLocation.address;
        cancelLocationSearch("destination");
      }
      locationMessage.textContent = `${mapSelectionMode === "pickup" ? "Pickup" : "Destination"} set from the map.`;
      updateMapMarkers();
    });
    void updateRoadRoute();
  });
}

function setMapView(is3d) {
  if (!mapHasLoaded) return;
  document.getElementById("map-view-2d").setAttribute("aria-pressed", String(!is3d));
  document.getElementById("map-view-3d").setAttribute("aria-pressed", String(is3d));
  if (is3d) {
    map.easeTo({
      pitch: 60,
      bearing: -16,
      zoom: Math.min(16, Math.max(15, map.getZoom())),
      duration: 650,
    });
    const routeSummary = currentRouteSummary ? `${currentRouteSummary} ` : "";
    mapStatus.textContent = `${routeSummary}Tilted 3D view. Drag to explore; 3D buildings appear where map data is available.`;
    return;
  }
  fitMapToRoute([
    [pickupLocation.lng, pickupLocation.lat],
    [destinationLocation.lng, destinationLocation.lat],
  ], { pitch: 0, bearing: 0 });
  const routeSummary = currentRouteSummary ? `${currentRouteSummary} ` : "";
  mapStatus.textContent = `${routeSummary}2D route view. Select Pickup or Destination, then tap the map to place a pin.`;
}

function centerOnCurrentLocation() {
  if (!mapHasLoaded || !currentLocation) return;
  map.flyTo({
    center: [currentLocation.lng, currentLocation.lat],
    zoom: Math.max(map.getZoom(), 14),
    duration: 650,
  });
}

async function resolveAddress(kind) {
  const input = kind === "pickup" ? pickupInput : destinationInput;
  const currentLocation = kind === "pickup" ? pickupLocation : destinationLocation;
  const query = input.value.trim();

  if (currentLocation?.address === query && Number.isFinite(currentLocation.lat)) {
    cancelLocationSearch(kind);
    return true;
  }
  if (query.length < 3) {
    locationMessage.textContent = "Enter at least 3 characters for a location.";
    return false;
  }

  const state = locationSearchStates[kind];
  const cacheKey = normalizedSearchQuery(query);
  if (
    state.timer !== null &&
    state.resultsQuery !== cacheKey &&
    state.pendingQuery !== cacheKey
  ) {
    window.clearTimeout(state.timer);
    state.timer = null;
    state.requestId += 1;
  }

  locationMessage.textContent = `Searching for ${kind} in The Gambia…`;
  try {
    const places = state.resultsQuery === cacheKey
      ? state.results
      : state.pendingQuery === cacheKey && state.pendingPromise
        ? await state.pendingPromise
        : await searchPlaces(query);
    if (input.value.trim() !== query) {
      return false;
    }
    const place = places[0];
    if (!place) {
      cancelLocationSearch(kind);
      locationMessage.textContent = `No Gambian place found for “${query}”. Choose a point on the map.`;
      return false;
    }

    const resolved = {
      lat: place.lat,
      lng: place.lng,
      address: query,
    };
    if (kind === "pickup") {
      pickupLocation = resolved;
    } else {
      destinationLocation = resolved;
    }
    cancelLocationSearch(kind);
    locationMessage.textContent = `Located: ${place.label}`;
    updateMapMarkers();
    return true;
  } catch (error) {
    console.error("Place search failed:", error.message);
    locationMessage.textContent = `${error.message} You can select a point on the map instead.`;
    return false;
  }
}

function watchCurrentLocation() {
  if (activeBooking && activeBooking.status !== "completed") {
    locationMessage.textContent = "The original booked route is locked until trip closeout.";
    return;
  }
  if (!navigator.geolocation) {
    locationMessage.textContent = "This browser does not support location access.";
    return;
  }

  if (geolocationWatchId !== null) {
    stopLocationWatch();
    locationMessage.textContent = currentLocation
      ? "GPS tracking paused. Your last location remains visible on the map."
      : "GPS tracking paused.";
    return;
  }

  let firstFix = true;
  const locationButton = document.getElementById("use-location");
  locationButton.textContent = "Getting GPS…";
  locationButton.setAttribute("aria-pressed", "true");
  locationMessage.textContent = "Requesting GPS permission…";
  geolocationWatchId = navigator.geolocation.watchPosition(
    (position) => {
      currentLocation = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
      if (firstFix) {
        pickupLocation = {
          lat: currentLocation.lat,
          lng: currentLocation.lng,
          address: "My current location",
        };
        pickupInput.value = pickupLocation.address;
        cancelLocationSearch("pickup");
        firstFix = false;
        updateMapMarkers();
      }
      updateCurrentLocationMarker();
      const accuracy = Number.isFinite(currentLocation.accuracy)
        ? `GPS accuracy about ±${Math.round(currentLocation.accuracy)} m.`
        : "GPS location is active.";
      locationMessage.textContent = `${accuracy} You can still place the destination pin manually.`;
      locationButton.textContent = "Stop tracking";
    },
    (error) => {
      const messages = {
        1: "Location permission was denied. Enter an address or choose a point on the map.",
        2: "Your location is unavailable. Try again or choose a point on the map.",
        3: "Location lookup timed out. Try again or choose a point on the map.",
      };
      locationMessage.textContent = messages[error.code] || "Could not read your location.";
      if (geolocationWatchId !== null) {
        navigator.geolocation.clearWatch(geolocationWatchId);
      }
      geolocationWatchId = null;
      locationButton.textContent = "Use my location";
      locationButton.setAttribute("aria-pressed", "false");
    },
    { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 },
  );
}

function stopLocationWatch() {
  if (geolocationWatchId !== null) {
    navigator.geolocation.clearWatch(geolocationWatchId);
    geolocationWatchId = null;
  }
  const locationButton = document.getElementById("use-location");
  locationButton.textContent = "Use my location";
  locationButton.setAttribute("aria-pressed", "false");
}

async function updateWaveStatus() {
  try {
    const response = await fetch("/api/health");
    if (!response.ok) {
      throw new Error("Backend health check failed.");
    }
    const health = await response.json();
    waveConfigured = health.waveConfigured === true;
    if (Number.isFinite(health.ratePerKm) && health.ratePerKm > 0) {
      ratePerKm = health.ratePerKm;
      Object.values(ridePrices).forEach((ride) => {
        ride.ratePerKm = ratePerKm;
      });
      updateFare();
    }
    document.getElementById("wave-status").textContent = waveConfigured
      ? "Checkout configured — confirm GMD support with Wave before launch"
      : "Demo only — online payment is not active yet";
    document.querySelector(".payment-disclaimer").textContent = waveConfigured
      ? "Wave checkout is enabled. Confirm your merchant wallet settles in GMD and test before launch."
      : "No online charge is made in demo mode. Live Wave checkout needs a merchant account configured for GMD.";
  } catch (error) {
    console.error("Backend health check failed:", error.message);
    document.getElementById("wave-status").textContent = "Backend unavailable — demo only";
  }
}

async function updateAccountLink() {
  try {
    const response = await fetch("/api/auth/me");
    if (response.status === 401) {
      return;
    }
    if (!response.ok) {
      throw new Error("Account status could not be loaded.");
    }
    const result = await response.json();
    signedInUser = result.user;
    const accountLink = document.getElementById("account-link");
    accountLink.href = signedInUser.role === "driver"
      ? "/driver.html"
      : signedInUser.role === "admin"
        ? "/dashboard.html"
        : "/dashboard.html";
    accountLink.querySelector(".account-label").textContent = "My account";
    if (signedInUser.role === "rider") {
      document.getElementById("rider-name").value = signedInUser.name;
      document.getElementById("rider-phone").value = signedInUser.phone;
      document.getElementById("rider-name").readOnly = true;
      document.getElementById("rider-phone").readOnly = true;
      const bookingsResponse = await fetch("/api/account/bookings");
      if (!bookingsResponse.ok) {
        throw new Error("Your active booking could not be loaded.");
      }
      const accountBookings = await bookingsResponse.json();
      const openBooking = accountBookings.bookings
        .filter((booking) => !["completed", "cancelled"].includes(booking.status))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
      if (openBooking) {
        activeBooking = openBooking;
        setTripRouteLocked(true);
        locationMessage.textContent = `Booking ${openBooking.id} is ${openBooking.status.replaceAll("_", " ")}. Track it from My account.`;
        window.setInterval(() => void refreshRiderBookingStatus(), 10000);
      }
    }
    updateFare();
  } catch (error) {
    console.error("Account status check failed:", error.message);
  }
}

async function refreshRiderBookingStatus() {
  if (signedInUser?.role !== "rider" || !activeBooking) return;
  try {
    const response = await fetch("/api/account/bookings");
    if (!response.ok) throw new Error("Your booking status could not be refreshed.");
    const result = await response.json();
    const current = result.bookings.find((booking) => booking.id === activeBooking.id);
    if (current) activeBooking = { ...activeBooking, ...current };
    if (current?.status === "completed" || current?.status === "cancelled") {
      activeBooking = null;
      setTripRouteLocked(false);
      locationMessage.textContent = "Trip complete. You can now update locations for another booking.";
    }
    updateFare();
  } catch (error) {
    console.error("Rider booking refresh failed:", error.message);
  }
}

async function createBooking() {
  if (!signedInUser) {
    openDialog({
      title: "Sign in to book",
      message: "You must create a rider account or sign in before booking. New accounts must verify a phone number. Your trips will then be linked to your account.",
      primaryLabel: "Sign in",
      onPrimary: () => window.location.assign("/login.html"),
      secondaryLabel: "Create rider account",
      secondaryHref: "/register.html",
    });
    return;
  }
  if (signedInUser.role !== "rider") {
    openDialog({
      title: "Rider account required",
      message: "Sign in with a rider account to book a trip.",
      primaryLabel: "Go to my portal",
      onPrimary: () => window.location.assign(signedInUser.role === "driver" ? "/driver.html" : "/dashboard.html"),
    });
    return;
  }
  if (activeBooking && activeBooking.status !== "completed") {
    locationMessage.textContent = "Complete the current trip before creating another booking.";
    return;
  }

  const nameInput = document.getElementById("rider-name");
  const phoneInput = document.getElementById("rider-phone");
  const name = nameInput.value.trim();
  const phone = phoneInput.value.trim();
  const phoneDigits = phone.replace(/\D/g, "");
  const localPhoneDigits = phoneDigits.startsWith("220") ? phoneDigits.slice(3) : phoneDigits;

  if (name.length < 2) {
    nameInput.setCustomValidity("Enter your name.");
    nameInput.reportValidity();
    nameInput.focus();
    return;
  }
  nameInput.setCustomValidity("");

  if (localPhoneDigits.length < 7 || localPhoneDigits.length > 9) {
    phoneInput.setCustomValidity("Enter a valid Gambian phone number.");
    phoneInput.reportValidity();
    phoneInput.focus();
    return;
  }
  phoneInput.setCustomValidity("");

  if (scheduled && (!scheduleInput.value || new Date(scheduleInput.value) <= new Date())) {
    scheduleInput.setCustomValidity("Choose a pickup time in the future.");
    scheduleInput.reportValidity();
    scheduleInput.focus();
    return;
  }
  scheduleInput.setCustomValidity("");

  if (!Number.isFinite(currentRouteKm) || currentRouteKm <= 0) {
    locationMessage.textContent = "Wait for a road-distance estimate before booking.";
    return;
  }

  const pickupReady = await resolveAddress("pickup");
  const destinationReady = await resolveAddress("destination");
  if (!pickupReady || !destinationReady) {
    return;
  }
  if (!Number.isFinite(currentRouteKm) || currentRouteKm <= 0) {
    locationMessage.textContent = "The updated route is still loading. Confirm after its kilometre estimate appears.";
    return;
  }

  const originalButtonLabel = bookButton.innerHTML;
  bookingSaving = true;
  bookButton.disabled = true;
  bookButton.querySelector("span").textContent = "Saving request…";

  const paymentMethod = document.querySelector('input[name="payment-method"]:checked').value;
  const payload = {
    name,
    phone,
    pickup: pickupInput.value.trim(),
    destination: destinationInput.value.trim(),
    pickupLocation: { lat: pickupLocation.lat, lng: pickupLocation.lng },
    destinationLocation: { lat: destinationLocation.lat, lng: destinationLocation.lng },
    ride: selectedRide,
    passengers,
    estimatedKm: Math.round(currentRouteKm * 10) / 10,
    paymentMethod,
    scheduledAt: scheduled ? scheduleInput.value : null,
    promoCode: promoApplied ? "RIDE30" : "",
  };

  try {
    const response = await fetch("/api/bookings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Booking could not be saved.");
    }

    const booking = { ...result.booking, ...result.tripSnapshot };
    activeBooking = booking;
    stopLocationWatch();
    window.location.assign(`/tracking.html?booking=${encodeURIComponent(booking.id)}`);
  } catch (error) {
    console.error("Booking request failed:", error.message);
    openDialog({
      title: "Booking could not be completed",
      message: error.message,
      details: ["Check that the local app server is running, then try again."],
      help: true,
    });
  } finally {
    bookingSaving = false;
    bookButton.disabled = false;
    bookButton.innerHTML = originalButtonLabel;
    updateFare();
  }
}

function setTripRouteLocked(locked) {
  pickupInput.disabled = locked;
  destinationInput.disabled = locked;
  document.getElementById("use-location").disabled = locked;
  document.getElementById("swap-locations").disabled = locked;
  document.getElementById("set-pickup-pin").disabled = locked;
  document.getElementById("set-destination-pin").disabled = locked;
}

async function handleWaveReturn() {
  const params = new URLSearchParams(window.location.search);
  const bookingId = params.get("booking");
  const paymentResult = params.get("payment");
  if (!bookingId || !paymentResult) {
    return;
  }

  window.history.replaceState({}, "", window.location.pathname);
  if (paymentResult === "failed") {
    openDialog({
      title: "Wave payment not confirmed",
      message: "Your payment was not confirmed. Your booking remains saved; no online payment was taken.",
      details: [`Booking reference: ${bookingId}`],
      help: true,
    });
    return;
  }

  try {
    const response = await fetch(`/api/bookings/${encodeURIComponent(bookingId)}/payment`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || "Payment status could not be verified.");
    }
    const paid = result.booking.paymentStatus === "succeeded";
    openDialog({
      title: paid ? "Wave payment confirmed" : "Payment is still processing",
      message: paid
        ? "Wave confirmed your payment. The live demo still requires an active driver service."
        : "We haven’t received payment confirmation yet. Please check Wave before trying to pay again.",
      details: [`Booking reference: ${bookingId}`, `Payment status: ${result.booking.paymentStatus}`],
      help: !paid,
    });
  } catch (error) {
    console.error("Payment confirmation check failed:", error.message);
    openDialog({
      title: "Payment status unavailable",
      message: "The booking is saved, but payment status could not be verified. Do not retry until you check Wave.",
      details: [`Booking reference: ${bookingId}`],
      help: true,
    });
  }
}

document.querySelectorAll(".ride-option").forEach((option) => {
  option.addEventListener("click", () => {
    selectedRide = option.dataset.ride;
    document.querySelectorAll(".ride-option").forEach((rideOption) => {
      const isSelected = rideOption === option;
      rideOption.classList.toggle("selected", isSelected);
      rideOption.setAttribute("aria-checked", String(isSelected));
    });

    passengers = Math.min(passengers, currentMaxPassengers());
    updatePassengerControls();
    updateFare();
  });
});

document.querySelectorAll('input[name="payment-method"]').forEach((input) => {
  input.addEventListener("change", () => {
    document.querySelectorAll(".payment-option").forEach((option) => {
      option.classList.toggle("selected", option.querySelector("input").checked);
    });
  });
});

document.getElementById("swap-locations").addEventListener("click", () => {
  if (activeBooking && activeBooking.status !== "completed") {
    locationMessage.textContent = "The original booked route is locked until trip closeout.";
    return;
  }
  cancelLocationSearch("pickup");
  cancelLocationSearch("destination");
  const previousPickup = pickupInput.value;
  pickupInput.value = destinationInput.value;
  destinationInput.value = previousPickup;
  [pickupLocation, destinationLocation] = [destinationLocation, pickupLocation];
  locationMessage.textContent = "Pickup and destination swapped.";
  updateMapMarkers();
});

document.getElementById("use-location").addEventListener("click", watchCurrentLocation);
for (const [kind, input] of [["pickup", pickupInput], ["destination", destinationInput]]) {
  input.addEventListener("input", () => handleLocationInput(kind));
  input.addEventListener("change", () => void resolveAddress(kind));
  input.addEventListener("keydown", (event) => {
    const state = locationSearchStates[kind];
    if (event.key === "Escape") {
      cancelLocationSearch(kind);
    } else if (event.key === "ArrowDown" && !state.list.hidden) {
      state.list.querySelector(".location-suggestion")?.focus();
    } else if (event.key === "Enter" && !state.list.hidden) {
      const firstOption = state.list.querySelector(".location-suggestion");
      if (firstOption) {
        event.preventDefault();
        firstOption.click();
      }
    }
  });
  input.addEventListener("blur", () => {
    window.setTimeout(() => {
      const state = locationSearchStates[kind];
      if (!state.list.contains(document.activeElement)) {
        state.list.hidden = true;
        input.setAttribute("aria-expanded", "false");
      }
    }, 150);
  });
}
document.getElementById("set-pickup-pin").addEventListener("click", () => setMapSelectionMode("pickup"));
document.getElementById("set-destination-pin").addEventListener("click", () => setMapSelectionMode("destination"));
document.getElementById("map-view-2d").addEventListener("click", () => setMapView(false));
document.getElementById("map-view-3d").addEventListener("click", () => setMapView(true));
document.getElementById("center-location").addEventListener("click", centerOnCurrentLocation);
document.getElementById("retry-route").addEventListener("click", () => {
  document.getElementById("retry-route").hidden = true;
  mapStatus.textContent = "Retrying road directions…";
  void updateRoadRoute();
});

document.getElementById("now-option").addEventListener("click", () => setScheduleChoice(false));
document.getElementById("later-option").addEventListener("click", () => setScheduleChoice(true));

passengerMinus.addEventListener("click", () => {
  passengers = Math.max(1, passengers - 1);
  updatePassengerControls();
});
passengerPlus.addEventListener("click", () => {
  passengers = Math.min(currentMaxPassengers(), passengers + 1);
  updatePassengerControls();
});

document.getElementById("promo-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = promoInput.value.trim().toUpperCase();
  promoMessage.classList.remove("error", "success");

  if (code !== "RIDE30") {
    promoMessage.textContent = code ? "That code is not valid. Try RIDE30." : "Enter a code to apply a discount.";
    promoMessage.classList.add("error");
    promoInput.focus();
    return;
  }

  promoApplied = true;
  promoInput.value = "RIDE30";
  promoInput.disabled = true;
  applyPromoButton.textContent = "Applied";
  applyPromoButton.disabled = true;
  promoMessage.textContent = "D 30 discount applied";
  promoMessage.classList.add("success");
  updateFare();
});

bookButton.addEventListener("click", () => void createBooking());

function openSupport() {
  openDialog({
    title: "Ride support",
    message: "This demo does not have a live support desk yet.",
    details: [
      "Bookings are stored locally on the demo server.",
      "Rider accounts, nearby driver offers, and driver trip updates are active while the local app is running.",
      "Background push notifications and Wave payments require external service configuration.",
    ],
    help: true,
  });
}

document.getElementById("help-button").addEventListener("click", openSupport);
document.getElementById("support-button").addEventListener("click", openSupport);
document.getElementById("terms-link").addEventListener("click", (event) => {
  event.preventDefault();
  openDialog({
    title: "Demo terms and location",
    message: "This demo stores bookings locally and offers rides to signed-in drivers who are sharing their location.",
    details: [
      "Map tiles and address searches use OpenStreetMap services.",
      "GPS access starts only after you choose Use my location.",
      "OpenStreetMap road routes do not include live traffic data.",
    ],
    help: true,
  });
});

document.getElementById("dialog-primary").addEventListener("click", () => {
  const action = dialogAction;
  dialogAction = null;
  dialog.close();
  action?.();
});
document.querySelector(".back-button").addEventListener("click", () => {
  document.querySelector(".intro").scrollIntoView({ behavior: "smooth", block: "start" });
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && dialog.open) {
    dialog.close();
  }
});
window.addEventListener("pagehide", stopLocationWatch);
window.addEventListener("pagehide", () => {
  if (roadRouteTimer !== null) {
    window.clearTimeout(roadRouteTimer);
    roadRouteTimer = null;
  }
  routeAbortController?.abort();
  for (const state of Object.values(locationSearchStates)) {
    if (state.timer !== null) {
      window.clearTimeout(state.timer);
    }
    state.controller?.abort();
  }
});

initializeMap();
updatePassengerControls();
updateFare();
void updateWaveStatus();
void updateAccountLink();
void handleWaveReturn();
