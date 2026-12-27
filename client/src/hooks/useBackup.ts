const BASE_URL = `${process.env.REACT_APP_API_BASE_URL}/api`;

export const downloadBackup = async (): Promise<void> => {
    const response = await fetch(`${BASE_URL}/backup`);
    if (!response.ok) throw new Error("Backup download failed");

    const contentDisposition = response.headers.get("content-disposition") ?? "";
    const filenameMatch = contentDisposition.match(/filename="?([^"]+)"?/);
    const filename = filenameMatch
        ? filenameMatch[1]
        : `persofi-backup-${new Date().toISOString().slice(0, 10)}.json`;

    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
};

export const restoreBackup = async (file: File): Promise<void> => {
    const text = await file.text();
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error(
            "This file isn't a Persofi backup (it isn't valid JSON). Nothing was changed.",
        );
    }
    const response = await fetch(`${BASE_URL}/backup/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => null);
        if (err?.message) throw new Error(err.message);
        // No readable reason in the response (e.g. a proxy answered); describe the status.
        throw new Error(
            response.status === 413
                ? "This backup file is too large to restore. Nothing was changed."
                : `The server refused the restore (HTTP ${response.status}).`,
        );
    }
};
