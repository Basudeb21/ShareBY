
let discoveredDevices = [];
let connectedDevices = new Map();
let incomingRequest = null;
const modal = document.getElementById("connectionModal");
const modalDeviceName = document.getElementById("modalDeviceName");

const acceptConnectionButton = document.getElementById("acceptConnection");
const rejectConnectionButton = document.getElementById("rejectConnection");
// ======================================
// DEVICE RENDERING
// ======================================

function renderDevices(devices = []) {
    discoveredDevices = Array.isArray(devices) ? devices : [];

    const search = deviceSearch.value.toLowerCase();

    const filteredDevices = discoveredDevices.filter(device => {
        return (
            (device.name || "").toLowerCase().includes(search) ||
            (device.platform || "").toLowerCase().includes(search)
        );
    });

    onlineCount.textContent =
        String(discoveredDevices.length).padStart(2, "0");

    deviceList.innerHTML = "";

    if (!filteredDevices.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No devices found.";
        deviceList.appendChild(empty);
        return;
    }

    filteredDevices.forEach(device => {
        const card = document.createElement("div");
        card.className = "device-card";

        const avatar = document.createElement("div");
        avatar.className = "device-avatar";
        avatar.textContent = (device.name || "D")[0].toUpperCase();

        const info = document.createElement("div");
        info.className = "device-info";

        const heading = document.createElement("h3");
        heading.textContent = device.name;

        const platform = document.createElement("p");
        platform.textContent =
            `${device.deviceType} • ${device.platform}`;

        const status = document.createElement("span");
        status.className = "online-status";
        status.textContent = "● Online";

        info.append(heading, platform, status);

        const button = document.createElement("button");
        button.dataset.deviceId = device.id;

        if (connectedDevices.has(device.id)) {
            button.className = "connect-btn connected";
            button.textContent = "Disconnect";
        } else {
            button.className = "connect-btn";
            button.textContent = "Connect";
        }

        card.append(avatar, info, button);
        deviceList.appendChild(card);
    });
}

// ======================================
// DEVICE DISCOVERY EVENTS
// ======================================

window.shareBy.onDevicesUpdated(renderDevices);

window.shareBy.getDevices().then(renderDevices);

deviceSearch.addEventListener("input", () => {
    renderDevices(discoveredDevices);
});

// ======================================
// CONNECTION STATUS
// ======================================

function updateConnections(connections) {
    connectedDevices = new Map(
        connections.map(device => [device.id, device])
    );

    renderDevices(discoveredDevices);
}

window.shareBy.onConnectionsUpdated(updateConnections);

window.shareBy.getConnections().then(updateConnections);

// ======================================
// CONNECT / DISCONNECT
// ======================================

deviceList.addEventListener("click", async event => {
    const button = event.target.closest(".connect-btn");

    if (!button) return;

    const id = button.dataset.deviceId;

    if (connectedDevices.has(id)) {
        button.disabled = true;
        button.textContent = "Disconnecting...";

        try {
            const result = await window.shareBy.disconnectDevice(id);

            if (!result.success) {
                alert(result.error);
            }
        } catch (error) {
            console.error("Disconnect failed:", error);
            alert("Unable to disconnect.");
        }

        button.disabled = false;
        return;
    }

    const device = discoveredDevices.find(item => item.id === id);

    if (!device) return;

    button.disabled = true;
    button.textContent = "Sending...";

    try {
        const result = await window.shareBy.requestConnection(id);

        if (result.success) {
            button.textContent = "Pending...";
        } else {
            alert(result.error);
            button.textContent = "Connect";
            button.disabled = false;
        }
    } catch (error) {
        console.error("Connection request failed:", error);
        button.textContent = "Connect";
        button.disabled = false;
    }
});

// ======================================
// INCOMING REQUEST
// ======================================

window.shareBy.onConnectionRequest(request => {
    console.log("[UI] Incoming connection request:", request);

    incomingRequest = request;

    modalDeviceName.textContent = request.name || "Unknown device";
    modal.classList.add("show");

    console.log("[UI] Connection modal opened.");
});

// ======================================
// ACCEPT
// ======================================

document.getElementById("acceptConnection").addEventListener(
    "click",
    async () => {
        if (!incomingRequest) return;

        const request = incomingRequest;

        const button = document.getElementById("acceptConnection");
        button.disabled = true;

        try {
            const result = await window.shareBy.respondConnection(
                request.requestId,
                true
            );

            if (!result.success) {
                alert(result.error);
            }
        } catch (error) {
            console.error(error);
            alert("Unable to accept connection.");
        }

        button.disabled = false;
        incomingRequest = null;
        modal.classList.remove("show");
    }
);

// ======================================
// REJECT
// ======================================

document.getElementById("rejectConnection").addEventListener(
    "click",
    async () => {
        if (!incomingRequest) return;

        const request = incomingRequest;

        const button = document.getElementById("rejectConnection");
        button.disabled = true;

        try {
            const result = await window.shareBy.respondConnection(
                request.requestId,
                false
            );

            if (!result.success) {
                alert(result.error);
            }
        } catch (error) {
            console.error(error);
            alert("Unable to reject connection.");
        }

        button.disabled = false;
        incomingRequest = null;
        modal.classList.remove("show");
    }
);

// ======================================
// OUTGOING CONNECTION RESULT
// ======================================

window.shareBy.onConnectionResult(result => {
    console.log("Connection result:", result);

    if (result.timeout) {
        alert(
            result.deviceName
                ? `Connection request to ${result.deviceName} timed out.`
                : "Connection request timed out."
        );
        return;
    }

    if (result.accepted) {
        alert(`${result.deviceName} accepted your request.`);
    } else {
        alert(`${result.deviceName} rejected your request.`);
    }
});

// ======================================
// REMOTE DISCONNECTION
// ======================================

window.shareBy.onConnectionDisconnected(data => {
    console.log("Device disconnected:", data);

    if (data.reason === "device-unreachable") {
        alert(`${data.deviceName} is no longer reachable.`);
    }
});

// ======================================
// INCOMING REQUEST EXPIRED
// ======================================

window.shareBy.onConnectionRequestExpired(data => {
    if (
        incomingRequest &&
        incomingRequest.requestId === data.requestId
    ) {
        incomingRequest = null;
        modal.classList.remove("show");
    }

    console.log("Connection request expired:", data);
});
