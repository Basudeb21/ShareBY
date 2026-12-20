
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
        const listener = (_event, data) => callback(data);
        ipcRenderer.on("devices:updated", listener);

        return () => {
            ipcRenderer.removeListener("devices:updated", listener);
        };
    },

    // Connection operations

    requestConnection: id =>
        ipcRenderer.invoke("connection:request", id),

    respondConnection: (id, accepted) =>
        ipcRenderer.invoke("connection:respond", id, accepted),

    disconnectDevice: id =>
        ipcRenderer.invoke("connection:disconnect", id),

    getConnections: () =>
        ipcRenderer.invoke("connections:get"),

    // Connection events

    onConnectionRequest: callback => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on("connection:incoming", listener);

        return () => {
            ipcRenderer.removeListener("connection:incoming", listener);
        };
    },

    onConnectionResult: callback => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on("connection:result", listener);

        return () => {
            ipcRenderer.removeListener("connection:result", listener);
        };
    },

    onConnectionsUpdated: callback => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on("connections:updated", listener);

        return () => {
            ipcRenderer.removeListener("connections:updated", listener);
        };
    },

    onConnectionDisconnected: callback => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on("connection:disconnected", listener);

        return () => {
            ipcRenderer.removeListener("connection:disconnected", listener);
        };
    },

    onConnectionRequestExpired: callback => {
        const listener = (_event, data) => callback(data);
        ipcRenderer.on("connection:request-expired", listener);

        return () => {
            ipcRenderer.removeListener("connection:request-expired", listener);
        };
    }
});
