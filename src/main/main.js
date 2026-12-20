
const {
    app,
    BrowserWindow,
    ipcMain,
    dialog
} = require("electron");

const http = require("http");
const path = require("path");
const os = require("os");
const fs = require("fs");
const crypto = require("crypto");
const { Bonjour } = require("bonjour-service");

// ======================================
// CONFIGURATION
// ======================================

const DISCOVERY_PORT = 47621;
const REQUEST_TIMEOUT = 30000;
const HEARTBEAT_INTERVAL = 10000;
const HEARTBEAT_TIMEOUT = 30000;

let mainWindow = null;
let bonjour = null;
let browser = null;
let deviceId = null;
let connectionServer = null;
let heartbeatTimer = null;

// ======================================
// STATE
// ======================================

const peers = new Map();
const pendingIncoming = new Map();
const pendingOutgoing = new Map();
const connections = new Map();

const incomingByDevice = new Map();
const outgoingByDevice = new Map();

// Messages waiting for the renderer to finish loading.
const pendingRendererMessages = [];

// ======================================
// DEVICE IDENTITY
// ======================================

function loadDeviceId() {
    const file = path.join(
        app.getPath("userData"),
        "device.json"
    );

    try {
        if (fs.existsSync(file)) {
            const data = JSON.parse(
                fs.readFileSync(file, "utf8")
            );

            if (data.deviceId) {
                return data.deviceId;
            }
        }
    } catch (error) {
        console.error(
            "[IDENTITY] Loading failed:",
            error
        );
    }

    const id = crypto.randomUUID();

    fs.mkdirSync(path.dirname(file), {
        recursive: true
    });

    fs.writeFileSync(
        file,
        JSON.stringify({ deviceId: id }, null, 2)
    );

    return id;
}

// ======================================
// NETWORK INFORMATION
// ======================================

function getNetworkInfo() {
    const interfaces = os.networkInterfaces();
    const addresses = [];

    for (const [interfaceName, entries] of Object.entries(interfaces)) {
        for (const entry of entries || []) {
            const isIPv4 =
                entry.family === "IPv4" ||
                entry.family === 4;

            if (
                !isIPv4 ||
                entry.internal ||
                entry.address.startsWith("169.254.")
            ) {
                continue;
            }

            const parts = entry.address
                .split(".")
                .map(Number);

            const isPrivate =
                parts[0] === 10 ||
                (
                    parts[0] === 172 &&
                    parts[1] >= 16 &&
                    parts[1] <= 31
                ) ||
                (
                    parts[0] === 192 &&
                    parts[1] === 168
                );

            addresses.push({
                interfaceName,
                address: entry.address,
                isPrivate
            });
        }
    }

    addresses.sort(
        (a, b) =>
            Number(b.isPrivate) - Number(a.isPrivate)
    );

    const primary = addresses[0] || null;

    return {
        connected: Boolean(primary),
        ip: primary?.address || null,
        interfaceName: primary?.interfaceName || null,
        interfaces: addresses,
        hostname: os.hostname(),
        platform: process.platform
    };
}

// ======================================
// RENDERER COMMUNICATION
// ======================================

function sendToRenderer(channel, data) {
    if (
        !mainWindow ||
        mainWindow.isDestroyed()
    ) {
        pendingRendererMessages.push({
            channel,
            data
        });

        return;
    }

    if (mainWindow.webContents.isLoading()) {
        pendingRendererMessages.push({
            channel,
            data
        });

        return;
    }

    mainWindow.webContents.send(channel, data);
}

function flushRendererMessages() {
    if (
        !mainWindow ||
        mainWindow.isDestroyed() ||
        mainWindow.webContents.isLoading()
    ) {
        return;
    }

    while (pendingRendererMessages.length > 0) {
        const message = pendingRendererMessages.shift();

        try {
            mainWindow.webContents.send(
                message.channel,
                message.data
            );
        } catch (error) {
            console.error(
                "[IPC] Message delivery failed:",
                error
            );
        }
    }
}

function sendDevices() {
    sendToRenderer(
        "devices:updated",
        Array.from(peers.values())
    );
}

function sendConnectionUpdates() {
    sendToRenderer(
        "connections:updated",
        Array.from(connections.values())
    );
}

function getDeviceKey(service) {
    return (
        service.txt?.deviceId ||
        `${service.name}-${service.host}`
    );
}

// ======================================
// HTTP HELPERS
// ======================================

function sendJson(res, statusCode, data) {
    res.writeHead(statusCode, {
        "Content-Type": "application/json"
    });

    res.end(JSON.stringify(data));
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = "";

        req.on("data", chunk => {
            body += chunk;

            if (Buffer.byteLength(body) > 1024 * 1024) {
                reject(
                    new Error("Request body too large")
                );

                req.destroy();
            }
        });

        req.on("end", () => {
            try {
                resolve(JSON.parse(body));
            } catch {
                reject(new Error("Invalid JSON"));
            }
        });

        req.on("error", reject);
    });
}

function postJson(ip, port, endpoint, data) {
    return new Promise((resolve, reject) => {
        const request = http.request(
            {
                hostname: ip,
                port,
                path: endpoint,
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                timeout: 5000
            },
            response => {
                let body = "";

                response.on("data", chunk => {
                    body += chunk;
                });

                response.on("end", () => {
                    let result = {};

                    try {
                        result = JSON.parse(body);
                    } catch {
                        // Ignore invalid response JSON.
                    }

                    if (
                        response.statusCode >= 200 &&
                        response.statusCode < 300
                    ) {
                        resolve(result);
                    } else {
                        reject(
                            new Error(
                                result.error ||
                                `HTTP ${response.statusCode}`
                            )
                        );
                    }
                });
            }
        );

        request.on("timeout", () => {
            request.destroy(
                new Error("Request timed out")
            );
        });

        request.on("error", reject);

        request.write(JSON.stringify(data));
        request.end();
    });
}

function normalizeRemoteIP(address) {
    if (!address) return null;

    return address.startsWith("::ffff:")
        ? address.substring(7)
        : address;
}

// ======================================
// CONNECTION HELPERS
// ======================================

function clearPendingRequest(requestId) {
    const outgoing = pendingOutgoing.get(requestId);

    if (outgoing?.timer) {
        clearTimeout(outgoing.timer);
    }

    if (outgoing) {
        outgoingByDevice.delete(outgoing.device.id);
    }

    const incoming = pendingIncoming.get(requestId);

    if (incoming?.timer) {
        clearTimeout(incoming.timer);
    }

    if (incoming) {
        incomingByDevice.delete(incoming.deviceId);
    }

    pendingOutgoing.delete(requestId);
    pendingIncoming.delete(requestId);
}

function removeConnection(
    targetDeviceId,
    reason = "disconnected"
) {
    const connection = connections.get(targetDeviceId);

    if (!connection) return;

    connections.delete(targetDeviceId);

    sendConnectionUpdates();

    sendToRenderer("connection:disconnected", {
        deviceId: targetDeviceId,
        deviceName: connection.name,
        reason
    });

    console.log(
        `[CONNECTION] ${connection.name} disconnected: ${reason}`
    );
}

function expireOutgoingRequest(requestId) {
    const outgoing = pendingOutgoing.get(requestId);

    if (!outgoing) return;

    clearPendingRequest(requestId);

    sendToRenderer("connection:result", {
        requestId,
        deviceId: outgoing.device.id,
        deviceName: outgoing.device.name,
        accepted: false,
        timeout: true
    });

    console.log(
        "[CONNECTION] Outgoing request timed out."
    );
}

function expireIncomingRequest(requestId) {
    const incoming = pendingIncoming.get(requestId);

    if (!incoming) return;

    clearPendingRequest(requestId);

    sendToRenderer("connection:request-expired", {
        requestId,
        deviceName: incoming.name
    });

    console.log(
        "[CONNECTION] Incoming request expired."
    );
}

// ======================================
// HTTP CONNECTION SERVER
// ======================================

function startConnectionServer() {
    connectionServer = http.createServer(
        async (req, res) => {
            try {
                const remoteIP = normalizeRemoteIP(
                    req.socket.remoteAddress
                );

                // ==================================
                // INCOMING CONNECTION REQUEST
                // ==================================

                if (
                    req.method === "POST" &&
                    req.url === "/connection/request"
                ) {
                    const data = await readJson(req);

                    if (
                        !data.requestId ||
                        !data.requesterId ||
                        !data.deviceName
                    ) {
                        return sendJson(res, 400, {
                            error: "Invalid connection request"
                        });
                    }

                    if (data.requesterId === deviceId) {
                        return sendJson(res, 400, {
                            error: "Cannot connect to yourself"
                        });
                    }

                    if (connections.has(data.requesterId)) {
                        return sendJson(res, 409, {
                            error: "Already connected"
                        });
                    }

                    if (
                        incomingByDevice.has(data.requesterId)
                    ) {
                        return sendJson(res, 409, {
                            error: "Request already pending"
                        });
                    }

                    if (
                        outgoingByDevice.has(data.requesterId)
                    ) {
                        return sendJson(res, 409, {
                            error: "Connection request already pending"
                        });
                    }

                    const incoming = {
                        requestId: data.requestId,
                        deviceId: data.requesterId,
                        name: data.deviceName,
                        ip: remoteIP,
                        port: DISCOVERY_PORT,
                        platform: data.platform || "unknown",
                        timer: null
                    };

                    incoming.timer = setTimeout(
                        () => expireIncomingRequest(
                            data.requestId
                        ),
                        REQUEST_TIMEOUT
                    );

                    pendingIncoming.set(
                        data.requestId,
                        incoming
                    );

                    incomingByDevice.set(
                        data.requesterId,
                        data.requestId
                    );

                    console.log(
                        "[CONNECTION] Incoming request:",
                        incoming.name
                    );

                    sendToRenderer(
                        "connection:incoming",
                        {
                            requestId: incoming.requestId,
                            deviceId: incoming.deviceId,
                            name: incoming.name,
                            ip: incoming.ip,
                            platform: incoming.platform
                        }
                    );

                    return sendJson(res, 202, {
                        success: true
                    });
                }

                // ==================================
                // ACCEPT / REJECT RESPONSE
                // ==================================

                if (
                    req.method === "POST" &&
                    req.url === "/connection/response"
                ) {
                    const data = await readJson(req);

                    const outgoing = pendingOutgoing.get(
                        data.requestId
                    );

                    if (!outgoing) {
                        return sendJson(res, 404, {
                            error: "Request expired or not found"
                        });
                    }

                    if (outgoing.device.ip !== remoteIP) {
                        return sendJson(res, 403, {
                            error: "Unexpected response source"
                        });
                    }

                    clearPendingRequest(data.requestId);

                    if (data.accepted === true) {
                        connections.set(
                            outgoing.device.id,
                            {
                                ...outgoing.device,
                                status: "connected",
                                lastSeen: Date.now()
                            }
                        );
                    }

                    sendToRenderer(
                        "connection:result",
                        {
                            requestId: data.requestId,
                            deviceId: outgoing.device.id,
                            deviceName: outgoing.device.name,
                            accepted: data.accepted === true
                        }
                    );

                    sendConnectionUpdates();

                    console.log(
                        "[CONNECTION] Response:",
                        data.accepted
                            ? "ACCEPTED"
                            : "REJECTED"
                    );

                    return sendJson(res, 200, {
                        success: true
                    });
                }

                // ==================================
                // DISCONNECT
                // ==================================

                if (
                    req.method === "POST" &&
                    req.url === "/connection/disconnect"
                ) {
                    const data = await readJson(req);

                    if (
                        !data.deviceId ||
                        !connections.has(data.deviceId)
                    ) {
                        return sendJson(res, 404, {
                            error: "Connection not found"
                        });
                    }

                    const connection = connections.get(
                        data.deviceId
                    );

                    if (connection.ip !== remoteIP) {
                        return sendJson(res, 403, {
                            error: "Unexpected disconnect source"
                        });
                    }

                    removeConnection(
                        data.deviceId,
                        "remote-disconnect"
                    );

                    return sendJson(res, 200, {
                        success: true
                    });
                }

                // ==================================
                // HEARTBEAT
                // ==================================

                if (
                    req.method === "POST" &&
                    req.url === "/connection/heartbeat"
                ) {
                    const data = await readJson(req);

                    const connection = connections.get(
                        data.deviceId
                    );

                    if (
                        !connection ||
                        connection.ip !== remoteIP
                    ) {
                        return sendJson(res, 404, {
                            error: "Connection not found"
                        });
                    }

                    connection.lastSeen = Date.now();

                    return sendJson(res, 200, {
                        success: true
                    });
                }

                return sendJson(res, 404, {
                    error: "Endpoint not found"
                });

            } catch (error) {
                console.error(
                    "[CONNECTION] Server request error:",
                    error
                );

                if (!res.headersSent) {
                    sendJson(res, 400, {
                        error: error.message
                    });
                }
            }
        }
    );

    connectionServer.on("error", error => {
        console.error(
            "[CONNECTION] Server error:",
            error
        );
    });

    connectionServer.listen(
        DISCOVERY_PORT,
        "0.0.0.0",
        () => {
            console.log(
                `[CONNECTION] Server listening on ${DISCOVERY_PORT}`
            );
        }
    );
}

// ======================================
// SEND CONNECTION REQUEST
// ======================================

async function requestConnection(targetDeviceId) {
    const device = Array.from(peers.values()).find(
        peer => peer.id === targetDeviceId
    );

    if (!device || !device.ip) {
        return {
            success: false,
            error: "Device unavailable"
        };
    }

    if (connections.has(targetDeviceId)) {
        return {
            success: false,
            error: "Already connected"
        };
    }

    if (outgoingByDevice.has(targetDeviceId)) {
        return {
            success: false,
            error: "Request already pending"
        };
    }

    if (incomingByDevice.has(targetDeviceId)) {
        return {
            success: false,
            error: "This device has already requested a connection"
        };
    }

    const requestId = crypto.randomUUID();

    const outgoing = {
        device,
        timer: null
    };

    outgoing.timer = setTimeout(
        () => expireOutgoingRequest(requestId),
        REQUEST_TIMEOUT
    );

    pendingOutgoing.set(requestId, outgoing);

    outgoingByDevice.set(
        targetDeviceId,
        requestId
    );

    try {
        await postJson(
            device.ip,
            device.port || DISCOVERY_PORT,
            "/connection/request",
            {
                requestId,
                requesterId: deviceId,
                deviceName: os.hostname(),
                platform: process.platform
            }
        );

        console.log(
            "[CONNECTION] Request sent:",
            device.name
        );

        return {
            success: true,
            requestId
        };

    } catch (error) {
        clearPendingRequest(requestId);

        return {
            success: false,
            error: error.message
        };
    }
}

// ======================================
// ACCEPT / REJECT REQUEST
// ======================================

async function respondConnection(
    requestId,
    accepted
) {
    const incoming = pendingIncoming.get(requestId);

    if (!incoming) {
        return {
            success: false,
            error: "Request expired or not found"
        };
    }

    clearPendingRequest(requestId);

    try {
        await postJson(
            incoming.ip,
            incoming.port,
            "/connection/response",
            {
                requestId,
                accepted: Boolean(accepted),
                responderId: deviceId,
                responderName: os.hostname()
            }
        );

        if (accepted) {
            connections.set(
                incoming.deviceId,
                {
                    id: incoming.deviceId,
                    name: incoming.name,
                    ip: incoming.ip,
                    port: incoming.port,
                    platform: incoming.platform,
                    status: "connected",
                    lastSeen: Date.now()
                }
            );
        }

        sendConnectionUpdates();

        console.log(
            "[CONNECTION] Request",
            accepted ? "accepted" : "rejected"
        );

        return {
            success: true
        };

    } catch (error) {
        console.error(
            "[CONNECTION] Response failed:",
            error
        );

        return {
            success: false,
            error: error.message
        };
    }
}

// ======================================
// DISCONNECT
// ======================================

async function disconnectDevice(targetDeviceId) {
    const connection = connections.get(targetDeviceId);

    if (!connection) {
        return {
            success: false,
            error: "Device is not connected"
        };
    }

    try {
        await postJson(
            connection.ip,
            connection.port || DISCOVERY_PORT,
            "/connection/disconnect",
            {
                // Send the ID of the device being disconnected.
                deviceId: targetDeviceId
            }
        );

    } catch (error) {
        console.warn(
            "[CONNECTION] Remote disconnect notification failed:",
            error.message
        );
    }

    removeConnection(
        targetDeviceId,
        "local-disconnect"
    );

    return {
        success: true
    };
}

// ======================================
// HEARTBEAT
// ======================================

function startHeartbeat() {
    heartbeatTimer = setInterval(async () => {
        for (const [id, connection] of connections.entries()) {
            try {
                await postJson(
                    connection.ip,
                    connection.port || DISCOVERY_PORT,
                    "/connection/heartbeat",
                    {
                        deviceId
                    }
                );

                connection.lastSeen = Date.now();

            } catch (error) {
                console.warn(
                    "[CONNECTION] Heartbeat failed:",
                    connection.name
                );

                if (
                    Date.now() - connection.lastSeen >
                    HEARTBEAT_TIMEOUT
                ) {
                    removeConnection(
                        id,
                        "device-unreachable"
                    );
                }
            }
        }
    }, HEARTBEAT_INTERVAL);
}

// ======================================
// DISCOVERY
// ======================================

function startDiscovery() {
    try {
        bonjour = new Bonjour();

        const network = getNetworkInfo();

        console.log(
            "========== SHAREBY DISCOVERY =========="
        );

        console.log("Device:", os.hostname());
        console.log("Device ID:", deviceId);
        console.log("Network IP:", network.ip);

        const service = bonjour.publish({
            name: `${os.hostname()}-ShareBy`,
            type: "shareby",
            port: DISCOVERY_PORT,
            txt: {
                deviceId,
                deviceName: os.hostname(),
                platform: process.platform,
                deviceType: "Desktop",
                ip: network.ip || ""
            }
        });

        service.on("up", () => {
            console.log(
                "[DISCOVERY] Service published."
            );
        });

        service.on("error", error => {
            console.error(
                "[DISCOVERY] Publish error:",
                error
            );
        });

        browser = bonjour.find({
            type: "shareby"
        });

        browser.on("up", service => {
            const remoteId = service.txt?.deviceId;

            if (
                !remoteId ||
                remoteId === deviceId
            ) {
                return;
            }

            const remoteIP =
                service.addresses?.find(address =>
                    /^\d{1,3}(\.\d{1,3}){3}$/.test(address)
                ) ||
                service.txt?.ip ||
                null;

            const peer = {
                id: remoteId,
                name:
                    service.txt?.deviceName ||
                    service.name,
                platform:
                    service.txt?.platform ||
                    "unknown",
                deviceType:
                    service.txt?.deviceType ||
                    "Desktop",
                ip: remoteIP,
                port: service.port,
                online: true
            };

            peers.set(remoteId, peer);

            console.log(
                "[DISCOVERY] Online:",
                peer.name,
                peer.ip
            );

            sendDevices();
        });

        browser.on("down", service => {
            const key = getDeviceKey(service);

            const peer = peers.get(key);

            if (!peer) return;

            peers.delete(key);

            const pendingId = outgoingByDevice.get(key);

            if (pendingId) {
                clearPendingRequest(pendingId);

                sendToRenderer(
                    "connection:result",
                    {
                        deviceId: key,
                        deviceName: peer.name,
                        accepted: false,
                        timeout: true
                    }
                );
            }

            console.log(
                "[DISCOVERY] Offline:",
                peer.name
            );

            sendDevices();
        });

    } catch (error) {
        console.error(
            "[DISCOVERY] Initialization failed:",
            error
        );
    }
}

// ======================================
// WINDOW
// ======================================

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 850,
        minWidth: 1000,
        minHeight: 650,
        frame: false,
        backgroundColor: "#080D18",

        webPreferences: {
            preload: path.join(
                __dirname,
                "../preload/preload.js"
            ),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    mainWindow.loadFile(
        path.join(
            __dirname,
            "../renderer/index.html"
        )
    );

    mainWindow.webContents.on(
        "did-finish-load",
        () => {
            // Deliver events that arrived while loading.
            flushRendererMessages();

            // Send the latest application state.
            sendDevices();
            sendConnectionUpdates();
        }
    );

    mainWindow.on("closed", () => {
        mainWindow = null;
    });
}

// ======================================
// WINDOW CONTROLS
// ======================================

ipcMain.on("window:minimize", () => {
    mainWindow?.minimize();
});

ipcMain.on("window:maximize", () => {
    if (!mainWindow) return;

    if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
    } else {
        mainWindow.maximize();
    }
});

ipcMain.on("window:close", () => {
    mainWindow?.close();
});

// ======================================
// IPC HANDLERS
// ======================================

ipcMain.handle(
    "network:get-info",
    getNetworkInfo
);

ipcMain.handle(
    "devices:get",
    () => Array.from(peers.values())
);

ipcMain.handle(
    "connection:request",
    (_event, id) => requestConnection(id)
);

ipcMain.handle(
    "connection:respond",
    (_event, id, accepted) =>
        respondConnection(id, accepted)
);

ipcMain.handle(
    "connections:get",
    () => Array.from(connections.values())
);

ipcMain.handle(
    "connection:disconnect",
    (_event, id) => disconnectDevice(id)
);

// ======================================
// FOLDER SELECTION
// ======================================

ipcMain.handle(
    "folder:select",
    async () => {
        if (!mainWindow) return null;

        const result = await dialog.showOpenDialog(
            mainWindow,
            {
                properties: [
                    "openDirectory",
                    "createDirectory"
                ]
            }
        );

        if (
            result.canceled ||
            !result.filePaths.length
        ) {
            return null;
        }

        return result.filePaths[0];
    }
);

// ======================================
// APPLICATION LIFECYCLE
// ======================================

app.whenReady().then(() => {
    deviceId = loadDeviceId();

    createWindow();

    startConnectionServer();
    startDiscovery();
    startHeartbeat();

    app.on("activate", () => {
        if (
            BrowserWindow.getAllWindows().length === 0
        ) {
            createWindow();
        }
    });
});

app.on("before-quit", () => {
    clearInterval(heartbeatTimer);

    for (const requestId of pendingIncoming.keys()) {
        clearPendingRequest(requestId);
    }

    for (const requestId of pendingOutgoing.keys()) {
        clearPendingRequest(requestId);
    }

    browser?.stop();
    bonjour?.destroy();

    connectionServer?.close();
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});
