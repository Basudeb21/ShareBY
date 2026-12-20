
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("shareBy", {
    getAppInfo: () => ({
        name: "ShareBy",
        platform: process.platform
    }),

    minimize: () => ipcRenderer.send("window:minimize"),
    maximize: () => ipcRenderer.send("window:maximize"),
    close: () => ipcRenderer.send("window:close"),

    selectFolder: () =>
        ipcRenderer.invoke("folder:select"),

    getNetworkInfo: () =>
        ipcRenderer.invoke("network:get-info"),

    getDevices: () =>
        ipcRenderer.invoke("devices:get"),

    onDevicesUpdated: callback => {
        const listener = (_event, devices) => callback(devices);

        ipcRenderer.on("devices:updated", listener);

        return () => {
            ipcRenderer.removeListener("devices:updated", listener);
        };
    },

    // Connection management
    requestConnection: deviceId =>
        ipcRenderer.invoke("connection:request", deviceId),

    respondConnection: (requestId, accepted) =>
        ipcRenderer.invoke("connection:respond", requestId, accepted),

    getConnections: () =>
        ipcRenderer.invoke("connections:get"),

    onConnectionRequest: callback => {
        const listener = (_event, request) => callback(request);

        ipcRenderer.on("connection:incoming", listener);

        return () => {
            ipcRenderer.removeListener("connection:incoming", listener);
        };
    },

    onConnectionResult: callback => {
        const listener = (_event, result) => callback(result);

        ipcRenderer.on("connection:result", listener);

        return () => {
            ipcRenderer.removeListener("connection:result", listener);
        };
    },

    onConnectionsUpdated: callback => {
        const listener = (_event, connections) => callback(connections);

        ipcRenderer.on("connections:updated", listener);

        return () => {
            ipcRenderer.removeListener("connections:updated", listener);
        };
    }
});
