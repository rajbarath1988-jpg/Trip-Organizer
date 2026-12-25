// ---------- Storage: IndexedDB keeps trips, stops and photos on the phone ----------
const DB_NAME = 'tripOrganizer';
let db;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('stops')) d.createObjectStore('stops', { keyPath: 'id', autoIncrement: true });
      if (!d.objectStoreNames.contains('photos')) {
        const p = d.createObjectStore('photos', { keyPath: 'id', autoIncrement: true });
        p.createIndex('stopId', 'stopId');
      }
      if (!d.objectStoreNames.contains('trips')) d.createObjectStore('trips', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => { db = req.result; resolve(); };
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r && r.result !== undefined ? r.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

const getTrips = () => tx('trips', 'readonly', s => s.getAll());
const addTrip = trip => tx('trips', 'readwrite', s => s.add(trip));
const updateTrip = trip => tx('trips', 'readwrite', s => s.put(trip));
const deleteTrip = id => tx('trips', 'readwrite', s => s.delete(id));
const getAllStops = () => tx('stops', 'readonly', s => s.getAll());
const addStop = stop => tx('stops', 'readwrite', s => s.add(stop));
const updateStop = stop => tx('stops', 'readwrite', s => s.put(stop));
const deleteStop = id => tx('stops', 'readwrite', s => s.delete(id));
const getPhotos = stopId => tx('photos', 'readonly', s => s.index('stopId').getAll(stopId));
const addPhoto = photo => tx('photos', 'readwrite', s => s.add(photo));
const deletePhoto = id => tx('photos', 'readwrite', s => s.delete(id));

async function getStopsOfTrip(tripId) {
  return (await getAllStops()).filter(s => s.tripId === tripId);
}

async function deleteStopWithPhotos(stopId) {
  const photos = await getPhotos(stopId);
  for (const p of photos) await deletePhoto(p.id);
  await deleteStop(stopId);
}

// Move stops from the first version into a trip called My First Trip
async function migrateOldStops() {
  const stops = await getAllStops();
  const orphans = stops.filter(s => !s.tripId);
  if (!orphans.length) return;
  const trips = await getTrips();
  let tripId;
  if (trips.length) tripId = trips[0].id;
  else tripId = await addTrip({ name: 'My First Trip', createdAt: Date.now() });
  for (const s of orphans) { s.tripId = tripId; await updateStop(s); }
}

// ---------- Helpers ----------
const app = document.getElementById('app');
const titleEl = document.getElementById('title');
const subtitleEl = document.getElementById('subtitle');
const photoInput = document.getElementById('photoInput');
let currentTab = 'trip';
let currentTripId = null;

function esc(t) {
  const d = document.createElement('div');
  d.textContent = t == null ? '' : t;
  return d.innerHTML;
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Shrink each photo so hundreds fit easily on the phone
function shrinkImage(file, maxSide = 1280, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => { URL.revokeObjectURL(url); b ? resolve(b) : reject(); }, 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(); };
    img.src = url;
  });
}

// ---------- GPS: find where you are and turn it into a place name ----------
function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('GPS not available'));
    navigator.geolocation.getCurrentPosition(
      p => resolve(p.coords),
      e => reject(e),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}

async function placeNameFrom(lat, lon) {
  try {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&lat=' + lat + '&lon=' + lon;
    const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
    const j = await res.json();
    const a = j.address || {};
    return a.city || a.town || a.village || a.suburb || a.county || (j.display_name || '').split(',')[0] || '';
  } catch (e) {
    return '';
  }
}

// ---------- Screen 1: List of trips ----------
async function showTrips() {
  currentTab = 'trip';
  setNav();
  titleEl.textContent = 'Trip Organizer';
  subtitleEl.textContent = 'My trips';
  const trips = (await getTrips()).sort((a, b) => a.createdAt - b.createdAt);
  let html = '<button class="btn" id="newTripBtn">+ New trip</button>';
  if (!trips.length) html += '<div class="empty">No trips yet. Tap New trip and give it a name, like Sri Lanka.</div>';
  for (const t of trips) {
    const stops = await getStopsOfTrip(t.id);
    let n = 0;
    for (const s of stops) n += (await getPhotos(s.id)).length;
    html += '<div class="card tripcard" data-id="' + t.id + '"><h3>' + esc(t.name) + '</h3>' +
      '<div class="meta">' + stops.length + ' stops · ' + n + ' photos</div></div>';
  }
  app.innerHTML = html;
  document.getElementById('newTripBtn').onclick = async () => {
    const name = prompt('Trip name, for example Sri Lanka');
    if (!name || !name.trim()) return;
    const id = await addTrip({ name: name.trim(), createdAt: Date.now() });
    showTrip(id);
  };
  app.querySelectorAll('.tripcard').forEach(c => c.onclick = () => showTrip(Number(c.dataset.id)));
}
// ---------- Screen 2: One trip with its stops ----------
async function showTrip(tripId) {
  currentTab = 'trip';
  currentTripId = tripId;
  setNav();
  const trips = await getTrips();
  const trip = trips.find(t => t.id === tripId);
  if (!trip) return showTrips();
  titleEl.textContent = trip.name;
  subtitleEl.textContent = 'Stops in this trip';
  const stops = (await getStopsOfTrip(tripId)).sort((a, b) => a.createdAt - b.createdAt);
  let html = '<button class="back" id="backBtn">< All trips</button>';
  html += '<button class="btn" id="addStopBtn">+ Add stop (use my location)</button>';
  html += '<p id="gpsMsg" style="margin:8px 2px;color:#6b7f83;font-size:13px"></p>';
  if (!stops.length) html += '<div class="empty">No stops yet. Tap Add stop when you arrive at a place.</div>';
  for (const s of stops) {
    const n = (await getPhotos(s.id)).length;
    html += '<div class="card" data-id="' + s.id + '"><h3>' + esc(s.name) + '</h3>' +
      '<div class="meta">Day ' + s.day + ' · ' + fmtDate(s.createdAt) + ' · ' + n + ' photos</div></div>';
  }
  html += '<div class="row"><button class="btn light" id="renameTripBtn">Rename trip</button><button class="btn danger" id="delTripBtn">Delete trip</button></div>';
  app.innerHTML = html;
  document.getElementById('backBtn').onclick = showTrips;
  document.getElementById('addStopBtn').onclick = () => onAddStop(tripId);
  app.querySelectorAll('.card').forEach(c => c.onclick = () => showStop(Number(c.dataset.id)));
  document.getElementById('renameTripBtn').onclick = async () => {
    const name = prompt('Trip name', trip.name);
    if (!name || !name.trim()) return;
    trip.name = name.trim();
    await updateTrip(trip);
    showTrip(tripId);
  };
  document.getElementById('delTripBtn').onclick = async () => {
    if (!confirm('Delete this trip, all its stops and all its photos?')) return;
    for (const s of stops) await deleteStopWithPhotos(s.id);
    await deleteTrip(tripId);
    showTrips();
  };
}

async function onAddStop(tripId) {
  const msg = document.getElementById('gpsMsg');
  msg.textContent = 'Finding your location...';
  let lat = null, lon = null, name = '';
  try {
    const pos = await getPosition();
    lat = pos.latitude; lon = pos.longitude;
    name = await placeNameFrom(lat, lon);
  } catch (e) {
    msg.textContent = 'Could not get location. You can type the place name.';
  }
  const typed = prompt('Place name', name || '');
  if (typed === null) { msg.textContent = ''; return; }
  const stops = await getStopsOfTrip(tripId);
  const first = stops.length ? Math.min(...stops.map(s => s.createdAt)) : Date.now();
  const day = Math.floor((Date.now() - first) / 86400000) + 1;
  const id = await addStop({ tripId, name: typed.trim() || 'New stop', lat, lon, day, createdAt: Date.now() });
  showStop(id);
}

// ---------- Screen 3: One stop with its photos ----------
async function showStop(stopId) {
  const stops = await getAllStops();
  const stop = stops.find(s => s.id === stopId);
  if (!stop) return showTrips();
  const photos = await getPhotos(stopId);
  titleEl.textContent = stop.name;
  subtitleEl.textContent = 'Day ' + stop.day + ' · ' + fmtDate(stop.createdAt);
  let html = '<button class="back" id="backBtn">< Back to trip</button>';
  html += '<input class="field" id="nameField" value="' + esc(stop.name) + '">';
  html += '<button class="btn light" id="renameBtn">Save name</button>';
  html += '<button class="btn" id="addPhotosBtn">Add photos from gallery</button>';
  html += '<p style="margin-top:8px;font-size:13px;color:#6b7f83">' + photos.length + ' photos in this stop</p>';
  html += '<div class="grid">';
  for (const p of photos) {
    html += '<div class="thumb"><img src="' + URL.createObjectURL(p.blob) + '"><button data-pid="' + p.id + '">x</button></div>';
  }
  html += '</div>';
  html += '<button class="btn danger" id="delStopBtn">Delete this stop</button>';
  app.innerHTML = html;
  document.getElementById('backBtn').onclick = () => showTrip(stop.tripId);
  document.getElementById('renameBtn').onclick = async () => {
    stop.name = document.getElementById('nameField').value.trim() || stop.name;
    await updateStop(stop);
    showStop(stopId);
  };
  document.getElementById('addPhotosBtn').onclick = () => {
    photoInput.onchange = async () => {
      const files = Array.from(photoInput.files);
      for (let i = 0; i < files.length; i++) {
        subtitleEl.textContent = 'Saving photo ' + (i + 1) + ' of ' + files.length + '...';
        try {
          const blob = await shrinkImage(files[i]);
          await addPhoto({ stopId, blob, createdAt: Date.now() });
        } catch (e) { /* skip a photo that cannot be read */ }
      }
      photoInput.value = '';
      showStop(stopId);
    };
    photoInput.click();
  };
  app.querySelectorAll('.thumb button').forEach(b => b.onclick = async () => {
    if (confirm('Remove this photo?')) { await deletePhoto(Number(b.dataset.pid)); showStop(stopId); }
  });
  document.getElementById('delStopBtn').onclick = async () => {
    if (confirm('Delete this stop and all its photos?')) { await deleteStopWithPhotos(stopId); showTrip(stop.tripId); }
  };
}

// ---------- Screen 4: Reel plans, one per place, about 60 seconds each ----------
const REEL_SECONDS = 60;

function makeCaption(trip, stop) {
  const place = stop.name;
  const tag = place.replace(/[^a-zA-Z0-9]/g, '');
  const tripTag = trip.name.replace(/[^a-zA-Z0-9]/g, '');
  return 'Day ' + stop.day + ' in ' + place + ' (' + trip.name + ')\n' +
    'Every corner here had a story. Save this for your own plan!\n\n' +
    '#' + tripTag + ' #' + tag + ' #TravelReels #TravelDiary #ExploreMore #WanderlustVibes';
}

async function showReels() {
  currentTab = 'reels';
  setNav();
  titleEl.textContent = 'Reel Plans';
  subtitleEl.textContent = 'One reel per place, about 60 seconds';
  const trips = (await getTrips()).sort((a, b) => a.createdAt - b.createdAt);
  let html = '';
  let any = false;
  const captions = {};
  for (const t of trips) {
    const stops = (await getStopsOfTrip(t.id)).sort((a, b) => a.createdAt - b.createdAt);
    let tripHtml = '';
    for (const s of stops) {
      const photos = (await getPhotos(s.id)).sort((a, b) => a.createdAt - b.createdAt);
      if (!photos.length) continue;
      any = true;
      const use = Math.min(photos.length, 15);
      const step = photos.length / use;
      const picked = [];
      for (let i = 0; i < use; i++) picked.push(photos[Math.floor(i * step)]);
      const hold = (REEL_SECONDS / use).toFixed(1);
      captions[s.id] = makeCaption(t, s);
      tripHtml += '<div class="card"><h3>' + esc(s.name) + '</h3>' +
        '<div class="meta">Use ' + use + ' photos, hold each about ' + hold + ' seconds</div>' +
        '<div class="strip">' + picked.map((p, i) => '<div><img src="' + URL.createObjectURL(p.blob) + '">' + (i + 1) + '</div>').join('') + '</div>' +
        '<div class="caption">' + esc(captions[s.id]) + '</div>' +
        '<button class="btn light" data-copy="' + s.id + '">Copy caption</button></div>';
    }
    if (tripHtml) html += '<h3 style="margin:14px 2px 8px">' + esc(t.name) + '</h3>' + tripHtml;
  }
  if (!any) html = '<div class="empty">Add stops and photos first. Your reel plans will appear here.</div>';
  app.innerHTML = html;
  app.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(captions[b.dataset.copy]); b.textContent = 'Copied!'; }
    catch (e) { b.textContent = 'Press and hold the caption to copy'; }
  });
}

// ---------- Navigation and start ----------
function setNav() {
  document.getElementById('navTrip').classList.toggle('active', currentTab === 'trip');
  document.getElementById('navReels').classList.toggle('active', currentTab === 'reels');
}
document.getElementById('navTrip').onclick = () => currentTripId ? showTrip(currentTripId) : showTrips();
document.getElementById('navReels').onclick = showReels;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
openDB().then(migrateOldStops).then(showTrips);
