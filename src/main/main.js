
const {
    app,
    BrowserWindow,
    ipcMain,
    dialog
} = require("electron");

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
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});
