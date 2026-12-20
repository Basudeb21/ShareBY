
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

let mainWindow;
let bonjour;
let browser;
let deviceId;

const DISCOVERY_PORT = 47621;
const peers = new Map();

const pendingIncoming = new Map();
const pendingOutgoing = new Map();
const connections = new Map();

let connectionServer;

// ======================================
// DEVICE IDENTITY
// ======================================

function loadDeviceId() {
    const file = path.join(app.getPath("userData"), "device.json");

    try {
        if (fs.existsSync(file)) {
            const data = JSON.parse(fs.readFileSync(file, "utf8"));

            if (data.deviceId) {
                return data.deviceId;
            }
        }
    } catch (error) {
        console.error("Device identity loading failed:", error);
    }

    const id = crypto.randomUUID();

    fs.mkdirSync(path.dirname(file), { recursive: true });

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
                entry.family === "IPv4" || entry.family === 4;

            if (
                !isIPv4 ||
                entry.internal ||
                entry.address.startsWith("169.254.")
            ) {
                continue;
            }

            const parts = entry.address.split(".").map(Number);

            const isPrivate =
                parts[0] === 10 ||
                (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
                (parts[0] === 192 && parts[1] === 168);

            addresses.push({
                interfaceName,
                address: entry.address,
                isPrivate
            });
        }
    }

    addresses.sort(
        (a, b) => Number(b.isPrivate) - Number(a.isPrivate)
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
// DEVICE LIST
// ======================================
function sendDevices() {
    if (
        !mainWindow ||
        mainWindow.isDestroyed() ||
        mainWindow.webContents.isLoading()
    ) {
        return;
    }

    mainWindow.webContents.send(
        "devices:updated",
        Array.from(peers.values())
    );
}

function getDeviceKey(service) {
    return service.txt?.deviceId ||
        `${service.name}-${service.host}`;
}


// ======================================
// CONNECTION MANAGEMENT
// ======================================

function sendToRenderer(channel, data) {
    if (
        !mainWindow ||
        mainWindow.isDestroyed() ||
        mainWindow.webContents.isLoading()
    ) {
        return;
    }

    mainWindow.webContents.send(channel, data);
}

function sendConnectionUpdates() {
    sendToRenderer(
        "connections:updated",
        Array.from(connections.values())
    );
}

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

            if (body.length > 1024 * 1024) {
                reject(new Error("Request body too large"));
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
        const request = http.request({
            hostname: ip,
            port,
            path: endpoint,
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            timeout: 5000
        }, response => {
            let body = "";

            response.on("data", chunk => {
                body += chunk;
            });

            response.on("end", () => {
                let result = {};

                try {
                    result = JSON.parse(body);
                } catch {
                    // Keep the empty result.
                }

                if (
                    response.statusCode >= 200 &&
                    response.statusCode < 300
                ) {
                    resolve(result);
                } else {
                    reject(
                        new Error(result.error || `HTTP ${response.statusCode}`)
                    );
                }
            });
        });

        request.on("timeout", () => {
            request.destroy(new Error("Connection request timed out"));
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

function startConnectionServer() {
    connectionServer = http.createServer(async (req, res) => {

        // ----------------------------------
        // INCOMING CONNECTION REQUEST
        // ----------------------------------

        if (
            req.method === "POST" &&
            req.url === "/connection/request"
        ) {
            try {
                const data = await readJson(req);

                if (
                    !data.requestId ||
                    !data.deviceId ||
                    !data.deviceName
                ) {
                    return sendJson(res, 400, {
                        error: "Invalid connection request"
                    });
                }

                const remoteIP = normalizeRemoteIP(
                    req.socket.remoteAddress
                );

                if (!remoteIP) {
                    return sendJson(res, 400, {
                        error: "Unable to identify requesting device"
                    });
                }

                pendingIncoming.set(data.requestId, {
                    requestId: data.requestId,
                    deviceId: data.deviceId,
                    name: data.deviceName,
                    ip: remoteIP,
                    port: DISCOVERY_PORT
                });

                console.log(
                    "[CONNECTION] Incoming request from:",
                    data.deviceName,
                    remoteIP
                );

                sendToRenderer("connection:incoming", {
                    requestId: data.requestId,
                    deviceId: data.deviceId,
                    name: data.deviceName,
                    ip: remoteIP,
                    platform: data.platform || "unknown"
                });

                return sendJson(res, 202, {
                    success: true,
                    message: "Request received"
                });

            } catch (error) {
                console.error(
                    "[CONNECTION] Request error:",
                    error
                );

                return sendJson(res, 400, {
                    error: error.message
                });
            }
        }

        // ----------------------------------
        // CONNECTION RESPONSE
        // ----------------------------------

        if (
            req.method === "POST" &&
            req.url === "/connection/response"
        ) {
            try {
                const data = await readJson(req);
                const outgoing = pendingOutgoing.get(data.requestId);

                if (!outgoing) {
                    return sendJson(res, 404, {
                        error: "Connection request not found"
                    });
                }

                pendingOutgoing.delete(data.requestId);

                if (data.accepted) {
                    connections.set(outgoing.device.id, {
                        id: outgoing.device.id,
                        name: outgoing.device.name,
                        ip: outgoing.device.ip,
                        platform: outgoing.device.platform,
                        status: "connected"
                    });
                }

                sendToRenderer("connection:result", {
                    requestId: data.requestId,
                    deviceId: outgoing.device.id,
                    deviceName: outgoing.device.name,
                    accepted: Boolean(data.accepted)
                });

                sendConnectionUpdates();

                console.log(
                    "[CONNECTION] Response received:",
                    data.accepted ? "ACCEPTED" : "REJECTED"
                );

                return sendJson(res, 200, {
                    success: true
                });

            } catch (error) {
                console.error(
                    "[CONNECTION] Response error:",
                    error
                );

                return sendJson(res, 400, {
                    error: error.message
                });
            }
        }

        sendJson(res, 404, {
            error: "Endpoint not found"
        });
    });

    connectionServer.on("error", error => {
        console.error("[CONNECTION] Server error:", error);
    });

    connectionServer.listen(
        DISCOVERY_PORT,
        "0.0.0.0",
        () => {
            console.log(
                `[CONNECTION] HTTP server listening on port ${DISCOVERY_PORT}`
            );
        }
    );
}


// ======================================
// START DISCOVERY
// ======================================
function startDiscovery() {
    try {
        bonjour = new Bonjour();

        const network = getNetworkInfo();
        const deviceName = os.hostname();

        console.log("\n========== SHAREBY DISCOVERY ==========");
        console.log("Device:", deviceName);
        console.log("Device ID:", deviceId);
        console.log("Platform:", process.platform);
        console.log("Network IP:", network.ip);
        console.log("Network interfaces:", network.interfaces);

        // Publish ShareBy service
        const service = bonjour.publish({
            name: `${deviceName}-ShareBy`,
            type: "shareby",
            port: DISCOVERY_PORT,
            txt: {
                deviceId,
                deviceName,
                platform: process.platform,
                deviceType: "Desktop",
                ip: network.ip || ""
            }
        });

        service.on("up", () => {
            console.log("SUCCESS: Bonjour service published!");
        });

        service.on("error", error => {
            console.error("Bonjour publishing error:", error);
        });

        console.log("ShareBy publishing initialized.");

        // Discover other ShareBy devices
        browser = bonjour.find({ type: "shareby" });

        browser.on("up", service => {
            console.log("\n[DISCOVERY] Raw service received:");
            console.log(JSON.stringify(service, null, 2));

            const remoteId = service.txt?.deviceId;

            if (remoteId === deviceId) {
                console.log("Ignoring own device.");
                return;
            }

            const addresses = service.addresses || [];

            const remoteIP =
                addresses.find(address =>
                    /^\d{1,3}(\.\d{1,3}){3}$/.test(address)
                ) ||
                service.txt?.ip ||
                null;

            const key = getDeviceKey(service);

            peers.set(key, {
                id: remoteId || key,
                name: service.txt?.deviceName || service.name,
                platform: service.txt?.platform || "unknown",
                deviceType: service.txt?.deviceType || "Desktop",
                ip: remoteIP,
                port: service.port,
                online: true
            });

            console.log("[DISCOVERY] Device discovered:", service.name);
            console.log("[DISCOVERY] Device IP:", remoteIP);

            sendDevices();
        });

        browser.on("down", service => {
            console.log("[DISCOVERY] Device offline:", service.name);

            peers.delete(getDeviceKey(service));
            sendDevices();
        });

    } catch (error) {
        console.error("Discovery initialization failed:", error);
    }
}


// ======================================
// CREATE WINDOW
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
            preload: path.join(__dirname, "../preload/preload.js"),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    mainWindow.loadFile(
        path.join(__dirname, "../renderer/index.html")
    );

    mainWindow.webContents.on("did-finish-load", () => {
        console.log("Renderer loaded. Sending device snapshot...");
        sendDevices();
    });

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

    mainWindow.isMaximized()
        ? mainWindow.unmaximize()
        : mainWindow.maximize();
});

ipcMain.on("window:close", () => {
    mainWindow?.close();
});

// ======================================
// NETWORK IPC
// ======================================

ipcMain.handle("network:get-info", () => {
    return getNetworkInfo();
});



// ======================================
// CONNECTION IPC
// ======================================

// Send a connection request to another device.
ipcMain.handle("connection:request", async (_event, deviceId) => {
    const device = Array.from(peers.values()).find(
        peer => peer.id === deviceId
    );

    if (!device || !device.ip) {
        return {
            success: false,
            error: "Device is unavailable"
        };
    }

    const requestId = crypto.randomUUID();

    pendingOutgoing.set(requestId, {
        device
    });

    try {
        await postJson(
            device.ip,
            device.port || DISCOVERY_PORT,
            "/connection/request",
            {
                requestId,
                deviceId,
                deviceName: os.hostname(),
                platform: process.platform
            }
        );

        console.log(
            "[CONNECTION] Request sent to:",
            device.name
        );

        return {
            success: true,
            requestId
        };

    } catch (error) {
        pendingOutgoing.delete(requestId);

        console.error(
            "[CONNECTION] Failed to send request:",
            error
        );

        return {
            success: false,
            error: error.message
        };
    }
});

// Accept or reject an incoming request.
ipcMain.handle(
    "connection:respond",
    async (_event, requestId, accepted) => {

        const incoming = pendingIncoming.get(requestId);

        if (!incoming) {
            return {
                success: false,
                error: "Request not found or already handled"
            };
        }

        pendingIncoming.delete(requestId);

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
                connections.set(incoming.deviceId, {
                    id: incoming.deviceId,
                    name: incoming.name,
                    ip: incoming.ip,
                    platform: "unknown",
                    status: "connected"
                });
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
                "[CONNECTION] Failed to respond:",
                error
            );

            return {
                success: false,
                error: error.message
            };
        }
    }
);

// Get current connections.
ipcMain.handle("connections:get", () => {
    return Array.from(connections.values());
});




// ======================================
// DEVICE IPC
// ======================================

ipcMain.handle("devices:get", () => {
    return Array.from(peers.values());
});

// ======================================
// FOLDER SELECTION
// ======================================

ipcMain.handle("folder:select", async () => {
    if (!mainWindow) return null;

    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ["openDirectory", "createDirectory"]
    });

    if (result.canceled || !result.filePaths.length) {
        return null;
    }

    return result.filePaths[0];
});

// ======================================
// APPLICATION LIFECYCLE
// ======================================

app.whenReady().then(() => {
    deviceId = loadDeviceId();

    createWindow();
    startConnectionServer();
    startDiscovery();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
            sendDevices();
        }
    });
});

app.on("before-quit", () => {
    browser?.stop();
    bonjour?.destroy();
    connectionServer?.close();
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});
