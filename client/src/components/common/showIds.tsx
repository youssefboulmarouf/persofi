import { FC, ReactNode, useSyncExternalStore } from "react";
import { TableCell } from "@mui/material";

// Whether tables show ids (R1-32): one choice for all of them, remembered in this browser.

const STORAGE_KEY = "persofi.tables.showIds";

/** The choice when the browser wouldn't store it; it then lasts until the page is reloaded. */
let unsaved: boolean | null = null;
const listeners = new Set<() => void>();

function read(): boolean {
    if (unsaved !== null) return unsaved;
    try {
        return window.localStorage.getItem(STORAGE_KEY) === "true";
    } catch {
        return false; // Storage is blocked.
    }
}

export function setShowIds(show: boolean): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, String(show));
        unsaved = null;
    } catch {
        unsaved = show;
    }
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    window.addEventListener("storage", listener); // Changed in another tab.
    return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", listener);
    };
}

export const useShowIds = (): boolean => useSyncExternalStore(subscribe, read);

/** A table cell for an id, or for its heading; there only while ids are shown. */
export const IdCell: FC<{ children: ReactNode }> = ({ children }) =>
    useShowIds() ? <TableCell>{children}</TableCell> : null;
