
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("shareBy", {
    getAppInfo: () => ({
        name: "ShareBy",
        platform: process.platform
    }),

    minimize: () => ipcRenderer.send("window:minimize"),
    maximize: () => ipcRenderer.send("window:maximize"),
    close: () => ipcRenderer.send("window:close"),

    selectFolder: () => ipcRenderer.invoke("folder:select"),

    getNetworkInfo: () =>
        ipcRenderer.invoke("network:get-info"),

    getDevices: () =>
        ipcRenderer.invoke("devices:get"),

    onDevicesUpdated: (callback) => {
        const listener = (_event, devices) => callback(devices);

        ipcRenderer.on("devices:updated", listener);

        return () => {
            ipcRenderer.removeListener("devices:updated", listener);
        };
    }
});
