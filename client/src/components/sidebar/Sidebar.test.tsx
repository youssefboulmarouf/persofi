import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Sidebar from "./Sidebar";
import Header from "../header/Header";

function showSidebar(isDesktop: boolean, mobileOpen: boolean, onClose = jest.fn()) {
    render(
        <MemoryRouter>
            <Sidebar isDesktop={isDesktop} mobileOpen={mobileOpen} onClose={onClose} />
        </MemoryRouter>,
    );
    return onClose;
}

describe("navigation on narrow screens", () => {
    it("keeps the drawer closed until it is opened", () => {
        showSidebar(false, false);
        // Closed, the drawer offers no navigation links to the user or to assistive technology.
        expect(screen.queryByRole("link", { name: "Accounts" })).not.toBeInTheDocument();
    });

    it("closes the drawer after a page is picked", () => {
        const onClose = showSidebar(false, true);
        fireEvent.click(screen.getByRole("link", { name: "Accounts" }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("opens from the header's menu button", () => {
        const onMenuClick = jest.fn();
        render(
            <MemoryRouter>
                <Header onMenuClick={onMenuClick} />
            </MemoryRouter>,
        );
        fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
        expect(onMenuClick).toHaveBeenCalledTimes(1);
    });
});

describe("navigation on wide screens", () => {
    it("keeps the sidebar open and doesn't try to close it on navigation", () => {
        const onClose = showSidebar(true, false);
        const accounts = screen.getByRole("link", { name: "Accounts" });
        expect(accounts).toBeVisible();
        fireEvent.click(accounts);
        expect(onClose).not.toHaveBeenCalled();
    });

    it("shows no menu button, since there is no drawer to open", () => {
        render(
            <MemoryRouter>
                <Header onMenuClick={null} />
            </MemoryRouter>,
        );
        expect(screen.queryByRole("button", { name: "Open navigation" })).not.toBeInTheDocument();
    });
});
