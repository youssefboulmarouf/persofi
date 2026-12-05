import Box from "@mui/material/Box";
import Drawer from "@mui/material/Drawer";
import List from "@mui/material/List";
import NavHeader from "./NavHeader";
import NavItem from "./NavItem";
import React, { useState } from "react";
import Logo from "../logo/Logo";
import Divider from "@mui/material/Divider";
import {
    appMenuItems,
    catalogMenuItems,
    financeMenuItems,
    Menu,
    peopleMenuItems,
    settingsMenuItems,
    storeMenuItems,
    transactionMenuItems,
} from "../common/Menu";

interface SidebarProps {
    /** Wide screens keep the sidebar open; narrow ones show it as a drawer over the page. */
    isDesktop: boolean;
    mobileOpen: boolean;
    onClose: () => void;
}

const SIDEBAR_WIDTH = 270;

const Sidebar: React.FC<SidebarProps> = ({ isDesktop, mobileOpen, onClose }) => {
    const [selectedItemId, setSelectedItemId] = useState<string>(appMenuItems[0].id);

    const handleSelectedItem = (itemId: string) => {
        setSelectedItemId(itemId);
        if (!isDesktop) onClose();
    };

    const content = (
        <Box sx={{ height: "100%" }}>
            <Box px={3}>
                <Logo />
            </Box>
            <Box sx={{ px: 3 }}>
                <List sx={{ pt: 0 }} className="sidebarNav">
                    <NavHeader label="Dashboard" />
                    {appMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}

                    <NavHeader label="Transactions" />
                    {transactionMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}

                    <NavHeader label="Settings" />
                    {financeMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}
                    <Divider />
                    {peopleMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}
                    <Divider />
                    {catalogMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}
                    <Divider />
                    {storeMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}
                    <Divider />
                    <NavHeader label="System" />
                    {settingsMenuItems.map((item: Menu) => (
                        <NavItem
                            item={item}
                            key={item.id}
                            selectedItemId={selectedItemId}
                            handleSelectedItem={handleSelectedItem}
                        />
                    ))}
                </List>
            </Box>
        </Box>
    );

    if (!isDesktop) {
        return (
            <Drawer
                anchor="left"
                variant="temporary"
                open={mobileOpen}
                onClose={onClose}
                ModalProps={{ keepMounted: true }}
                PaperProps={{ sx: { width: SIDEBAR_WIDTH, boxSizing: "border-box" } }}
            >
                {content}
            </Drawer>
        );
    }

    return (
        <Box sx={{ zIndex: 100, width: SIDEBAR_WIDTH, flexShrink: 0 }}>
            <Drawer
                anchor="left"
                open
                variant="permanent"
                PaperProps={{ sx: { width: SIDEBAR_WIDTH, boxSizing: "border-box" } }}
            >
                {content}
            </Drawer>
        </Box>
    );
};

export default Sidebar;
