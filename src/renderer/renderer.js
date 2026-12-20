
const navButtons = document.querySelectorAll(".nav-btn");

const modal = document.getElementById("connectionModal");
const modalDeviceName = document.getElementById("modalDeviceName");

const fileInput = document.getElementById("fileInput");
const selectedFiles = document.getElementById("selectedFiles");
const dropZone = document.getElementById("dropZone");

let selectedDevice = null;
let filesToShare = [];


// ======================================
// WINDOW CONTROLS
// ======================================

document.getElementById("closeWindow").addEventListener("click", () => {
    window.shareBy.close();
});

document.getElementById("minimizeWindow").addEventListener("click", () => {
    window.shareBy.minimize();
});

document.getElementById("maximizeWindow").addEventListener("click", () => {
    window.shareBy.maximize();
});


// ======================================
// NAVIGATION
// ======================================

navButtons.forEach(button => {

    button.addEventListener("click", () => {

        navButtons.forEach(btn => btn.classList.remove("active"));
        button.classList.add("active");

        const target = button.dataset.tab;

        // The main workspace remains in place.
        // These buttons are navigation placeholders for now.
        if (target === "devices") {
            document.querySelector(".devices-panel").scrollTop = 0;
        }

        if (target === "history") {
            alert("Transfer history will be implemented next.");
        }

        if (target === "transfers") {
            document.querySelector(".progress-card").scrollIntoView({
                behavior: "smooth",
                block: "nearest"
            });
        }

    });

});


// ======================================
// REAL DEVICE DISCOVERY
// ======================================
// ======================================
// REAL DEVICE DISCOVERY
// ======================================

const deviceList = document.getElementById("deviceList");
const onlineCount = document.getElementById("onlineCount");
const deviceSearch = document.getElementById("deviceSearch");

let discoveredDevices = [];
let connectedDevices = new Map();

function getDeviceLetter(device) {
    return (device.name || "Device").charAt(0).toUpperCase();
}

function getDeviceColor(device) {
    const platform = (device.platform || "").toLowerCase();

    if (platform.includes("linux")) return "purple";
    if (platform.includes("win")) return "orange";
    if (platform.includes("darwin")) return "green";

    return "purple";
}

function renderDevices(devices = []) {
    console.log("Rendering devices:", devices);

    discoveredDevices = Array.isArray(devices) ? devices : [];

    if (!deviceList || !onlineCount || !deviceSearch) {
        console.error("Device list HTML elements are missing.");
        return;
    }

    const search = deviceSearch.value.toLowerCase();

    const filteredDevices = discoveredDevices.filter(device => {
        const name = (device.name || "").toLowerCase();
        const platform = (device.platform || "").toLowerCase();

        return name.includes(search) || platform.includes(search);
    });

    onlineCount.textContent = String(discoveredDevices.length).padStart(2, "0");

    deviceList.innerHTML = "";

    if (filteredDevices.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";

        const heading = document.createElement("h3");
        const description = document.createElement("p");

        heading.textContent = discoveredDevices.length
            ? "No matching devices"
            : "No devices found";

        description.textContent = discoveredDevices.length
            ? "Try another search."
            : "Open ShareBy on another device on the same network.";

        empty.append(heading, description);
        deviceList.appendChild(empty);

        return;
    }

    filteredDevices.forEach(device => {
        const card = document.createElement("div");
        card.className = "device-card";

        const avatar = document.createElement("div");
        avatar.className = `device-avatar ${getDeviceColor(device)}`;
        avatar.textContent = getDeviceLetter(device);

        const info = document.createElement("div");
        info.className = "device-info";

        const heading = document.createElement("h3");
        heading.textContent = device.name || "Unknown Device";

        const platform = document.createElement("p");
        platform.textContent =
            `${device.deviceType || "Desktop"} • ${device.platform || "Unknown"}`;

        const status = document.createElement("span");
        status.className = "online-status";
        status.textContent = "● Online";

        info.append(heading, platform, status);

        const button = document.createElement("button");

        button.dataset.deviceId = device.id;

        if (connectedDevices.has(device.id)) {
            button.className = "connect-btn connected";
            button.textContent = "Connected";
            button.disabled = true;
        } else {
            button.className = "connect-btn";
            button.textContent = "Connect";
            button.disabled = false;
        }

        card.append(avatar, info, button);
        deviceList.appendChild(card);
    });
}

// Listen for live updates.
window.shareBy.onDevicesUpdated(devices => {
    console.log("IPC EVENT: devices:updated", devices);
    renderDevices(devices);
});

// Fetch current devices.
window.shareBy.getDevices()
    .then(devices => {
        console.log("IPC RESPONSE: devices:get", devices);
        renderDevices(devices);
    })
    .catch(error => {
        console.error("Failed to fetch devices:", error);
    });

// Search devices.
deviceSearch.addEventListener("input", () => {
    renderDevices(discoveredDevices);
});



// Receive live discovery updates.
window.shareBy.onDevicesUpdated(renderDevices);

// Get the initial device list.
window.shareBy.getDevices().then(renderDevices);

// Search devices.
deviceSearch.addEventListener("input", () => {
    renderDevices(discoveredDevices);
});

// ======================================
// CONNECTION REQUEST MODAL
// ======================================

// ======================================
// CONNECTION MANAGEMENT UI
// ======================================

let incomingRequest = null;

// Send connection request.
deviceList.addEventListener("click", async event => {
    const button = event.target.closest(".connect-btn");

    if (!button) return;

    const device = discoveredDevices.find(
        item => item.id === button.dataset.deviceId
    );

    if (!device) return;

    button.disabled = true;
    button.textContent = "Sending...";

    try {
        const result = await window.shareBy.requestConnection(device.id);

        if (result.success) {
            alert(`Connection request sent to ${device.name}.`);
        } else {
            alert(`Could not send request: ${result.error}`);
        }

    } catch (error) {
        console.error("Connection request failed:", error);
        alert("Failed to send connection request.");
    } finally {
        button.disabled = false;
        button.textContent = "Connect";
    }
});

// Receive connection requests from other devices.
window.shareBy.onConnectionRequest(request => {
    console.log("Incoming connection request:", request);

    incomingRequest = request;

    modalDeviceName.textContent = request.name;
    modal.classList.add("show");
});

// Accept incoming request.
document.getElementById("acceptConnection").addEventListener(
    "click",
    async () => {
        if (!incomingRequest) return;

        const request = incomingRequest;

        const result = await window.shareBy.respondConnection(
            request.requestId,
            true
        );

        if (result.success) {
            alert(`Connected with ${request.name}!`);
        } else {
            alert(`Connection failed: ${result.error}`);
        }

        incomingRequest = null;
        modal.classList.remove("show");
    }
);

// Reject incoming request.
document.getElementById("rejectConnection").addEventListener(
    "click",
    async () => {
        if (!incomingRequest) return;

        const request = incomingRequest;

        const result = await window.shareBy.respondConnection(
            request.requestId,
            false
        );

        if (!result.success) {
            alert(`Could not reject request: ${result.error}`);
        }

        incomingRequest = null;
        modal.classList.remove("show");
    }
);

// Receive the response on the requesting device.
window.shareBy.onConnectionResult(result => {
    console.log("Connection result:", result);

    if (result.accepted) {
        alert(`${result.deviceName} accepted your connection request!`);
    } else {
        alert(`${result.deviceName} rejected your connection request.`);
    }
});

window.shareBy.onConnectionsUpdated(connections => {
    console.log("Connected devices:", connections);

    connectedDevices = new Map(
        connections.map(device => [device.id, device])
    );

    renderDevices(discoveredDevices);
});


window.shareBy.getConnections().then(connections => {
    console.log("Current connections:", connections);

    connectedDevices = new Map(
        connections.map(device => [device.id, device])
    );

    renderDevices(discoveredDevices);
});




// ======================================
// FILE SELECTION
// ======================================

document.getElementById("browseFiles").addEventListener("click", () => {
    fileInput.click();
});

fileInput.addEventListener("change", () => {

    addFiles(fileInput.files);

});

function addFiles(files) {

    const newFiles = Array.from(files);

    newFiles.forEach(file => {

        const exists = filesToShare.some(
            existing =>
                existing.name === file.name &&
                existing.size === file.size &&
                existing.lastModified === file.lastModified
        );

        if (!exists) {
            filesToShare.push(file);
        }

    });

    renderFiles();

}


function renderFiles() {

    selectedFiles.innerHTML = "";

    filesToShare.forEach((file, index) => {

        const item = document.createElement("div");
        item.className = "selected-file";

        const name = document.createElement("span");
        name.textContent = `📄 ${file.name} (${formatSize(file.size)})`;

        const remove = document.createElement("button");
        remove.textContent = "×";
        remove.style.background = "transparent";
        remove.style.color = "#22d3ee";
        remove.style.fontSize = "16px";

        remove.addEventListener("click", () => {
            filesToShare.splice(index, 1);
            renderFiles();
        });

        item.append(name, remove);
        selectedFiles.appendChild(item);

    });

}


function formatSize(bytes) {

    if (bytes < 1024) return `${bytes} B`;

    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }

    if (bytes < 1024 * 1024 * 1024) {
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;

}


// ======================================
// DRAG AND DROP
// ======================================

dropZone.addEventListener("dragover", event => {

    event.preventDefault();
    dropZone.classList.add("dragging");

});

dropZone.addEventListener("dragleave", event => {

    if (!dropZone.contains(event.relatedTarget)) {
        dropZone.classList.remove("dragging");
    }

});

dropZone.addEventListener("drop", event => {

    event.preventDefault();

    dropZone.classList.remove("dragging");

    addFiles(event.dataTransfer.files);

});


// ======================================
// REFRESH DEVICES
// ======================================

document.getElementById("refreshDevices").addEventListener("click", event => {

    const button = event.currentTarget;

    button.textContent = "Refreshing...";

    setTimeout(() => {
        button.textContent = "↻ Refresh Devices";
    }, 800);

});


// ======================================
// FOLDER SELECTION
// ======================================

document.querySelectorAll(".folder-item").forEach(folder => {

    folder.addEventListener("click", () => {

        document.querySelectorAll(".folder-item").forEach(item => {
            item.classList.remove("selected");
        });

        folder.classList.add("selected");

    });

});


// ======================================
// CHANGE RECEIVE LOCATION
// ======================================

document.getElementById("changeLocation").addEventListener("click", async () => {

    try {
        const folder = await window.shareBy.selectFolder();

        if (folder) {
            document.getElementById("receiveLocation").textContent = folder;
        }

    } catch (error) {
        console.error("Folder selection failed:", error);
        alert("Unable to select folder.");
    }

});


// ======================================
// SETTINGS
// ======================================

document.getElementById("settingsBtn").addEventListener("click", () => {
    alert("Settings will be implemented later.");
});


// ======================================
// APP INFORMATION
// ======================================

const appInfo = window.shareBy.getAppInfo();

console.log("Application:", appInfo.name);
console.log("Platform:", appInfo.platform);


// ======================================
// REAL NETWORK INFORMATION
// ======================================

async function updateNetworkInfo() {
    const statusElement = document.getElementById("networkStatus");
    const ipElement = document.getElementById("localIp");
    const dotElement = document.getElementById("connectionDot");

    try {
        const network = await window.shareBy.getNetworkInfo();

        if (network.connected) {
            statusElement.textContent = "LAN READY";
            statusElement.classList.remove("offline");

            dotElement.classList.remove("offline");

            ipElement.textContent = network.ip;

            console.log("Network interface:", network.interfaceName);
            console.log("Local IP:", network.ip);
            console.log("Available interfaces:", network.interfaces);
        } else {
            statusElement.textContent = "OFFLINE";
            statusElement.classList.add("offline");

            dotElement.classList.add("offline");

            ipElement.textContent = "No LAN address";
        }
    } catch (error) {
        console.error("Network detection failed:", error);

        statusElement.textContent = "ERROR";
        statusElement.classList.add("offline");

        dotElement.classList.add("offline");

        ipElement.textContent = "Unavailable";
    }
}

// Detect network information when ShareBy starts.
updateNetworkInfo();

// Refresh network information periodically.
setInterval(updateNetworkInfo, 10000);
