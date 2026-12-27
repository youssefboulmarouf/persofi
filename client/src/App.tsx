import React, { useState } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Container, CssBaseline, styled, useMediaQuery } from "@mui/material";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeSettings } from "./theme/Theme";
import Sidebar from "./components/sidebar/Sidebar";
import Header from "./components/header/Header";
import Box from "@mui/material/Box";
import AppProviders from "./AppProviders";
import { Accounts } from "./components/account/Accounts";
import { Dashboard } from "./components/dashborad/Dashboard";
import { Categories } from "./components/category/Categories";
import { Persons } from "./components/person/Persons";
import { Stores } from "./components/store/Stores";
import { Brands } from "./components/brand/Brands";
import { Products } from "./components/product/Products";
import { Transactions } from "./components/transaction/Transactions";
import { TransactionWorkspace } from "./components/transaction/workspace/TransactionWorkspace";
import { RecurringPayments } from "./components/recurring/RecurringPayments";
import { Settings } from "./components/settings/Settings";

const PageWrapper = styled("div")(() => ({
    display: "flex",
    flexGrow: 1,
    paddingBottom: "60px",
    flexDirection: "column",
    zIndex: 1,
    width: "100%",
    backgroundColor: "transparent",
}));

const MainWrapper = styled("div")(() => ({
    display: "flex",
    minHeight: "100vh",
    width: "100%",
}));

const App: React.FC = () => {
    const theme = ThemeSettings();
    const isDesktop = useMediaQuery(theme.breakpoints.up("md"));
    const [navOpen, setNavOpen] = useState(false);

    return (
        <ThemeProvider theme={theme}>
            <CssBaseline />
            <MainWrapper>
                <BrowserRouter>
                    <Sidebar
                        isDesktop={isDesktop}
                        mobileOpen={navOpen}
                        onClose={() => setNavOpen(false)}
                    />
                    <PageWrapper className="page-wrapper">
                        <Header onMenuClick={isDesktop ? null : () => setNavOpen(true)} />
                        <Container sx={{ maxWidth: "100%!important" }}>
                            <Box sx={{ minHeight: "calc(100vh - 170px)" }}>
                                <AppProviders>
                                    <Routes>
                                        <Route path="/" element={<Dashboard />} />
                                        <Route path="/accounts" element={<Accounts />} />
                                        <Route path="/persons" element={<Persons />} />
                                        <Route path="/categories" element={<Categories />} />
                                        <Route path="/stores" element={<Stores />} />
                                        <Route path="/brands" element={<Brands />} />
                                        <Route path="/products" element={<Products />} />
                                        <Route path="/transactions" element={<Transactions />} />
                                        <Route
                                            path="/transactions/new"
                                            element={<TransactionWorkspace />}
                                        />
                                        <Route
                                            path="/transactions/:id"
                                            element={<TransactionWorkspace />}
                                        />
                                        <Route
                                            path="/recurring-payments"
                                            element={<RecurringPayments />}
                                        />
                                        <Route path="/settings" element={<Settings />} />
                                    </Routes>
                                </AppProviders>
                            </Box>
                        </Container>
                    </PageWrapper>
                </BrowserRouter>
            </MainWrapper>
        </ThemeProvider>
    );
};

export default App;
