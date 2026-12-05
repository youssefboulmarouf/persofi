import { FC } from "react";
import { Box, Card, Stack, Typography } from "@mui/material";
import EditNoteIcon from "@mui/icons-material/EditNote";
import DocumentScannerIcon from "@mui/icons-material/DocumentScanner";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";

/**
 * How the transaction is entered: a choice, not an action. Manual entry is the only mode in
 * Release 1, so it is shown selected and Scan Receipt is shown unavailable, with the reason.
 */
export const EntryModeSelector: FC = () => (
    <Stack
        role="radiogroup"
        aria-label="Entry mode"
        direction={{ xs: "column", sm: "row" }}
        spacing={2}
    >
        <Card
            role="radio"
            aria-checked="true"
            aria-labelledby="manual-entry-label"
            aria-describedby="manual-entry-hint"
            variant="outlined"
            sx={{ flex: 1, p: 2, borderColor: "primary.main", borderWidth: 2 }}
        >
            <Stack direction="row" spacing={2} alignItems="center">
                <EditNoteIcon color="primary" fontSize="large" />
                <Box flexGrow={1}>
                    <Typography id="manual-entry-label" variant="h6">
                        Manual Entry
                    </Typography>
                    <Typography id="manual-entry-hint" variant="body2" color="text.secondary">
                        Type in the amounts from your receipt or statement.
                    </Typography>
                </Box>
                <CheckCircleIcon color="primary" aria-hidden="true" />
            </Stack>
        </Card>
        <Card
            role="radio"
            aria-checked="false"
            aria-disabled="true"
            aria-labelledby="scan-receipt-label"
            aria-describedby="scan-receipt-hint"
            variant="outlined"
            sx={{ flex: 1, p: 2, opacity: 0.6 }}
        >
            <Stack direction="row" spacing={2} alignItems="center">
                <DocumentScannerIcon fontSize="large" />
                <Box>
                    <Typography id="scan-receipt-label" variant="h6">
                        Scan Receipt
                    </Typography>
                    <Typography id="scan-receipt-hint" variant="body2" color="text.secondary">
                        Coming in Release 2.
                    </Typography>
                </Box>
            </Stack>
        </Card>
    </Stack>
);
