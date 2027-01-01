import { PaginationController } from "./usePaginationController";
import {
    Checkbox,
    FormControlLabel,
    Stack,
    TableCell,
    TableFooter,
    TablePagination,
    TableRow,
} from "@mui/material";
import React from "react";
import { setShowIds, useShowIds } from "./showIds";

interface PaginationProps {
    paginationController: PaginationController<any>;
}

const Pagination: React.FC<PaginationProps> = ({ paginationController }) => {
    const showIds = useShowIds();
    return (
        <TableFooter>
            <TableRow>
                {/* More columns than any table has, as MUI does for a pagination cell. */}
                <TableCell colSpan={1000} sx={{ p: 0 }}>
                    <Stack direction="row" alignItems="center" flexWrap="wrap" columnGap={2}>
                        <FormControlLabel
                            control={
                                <Checkbox
                                    size="small"
                                    checked={showIds}
                                    onChange={(e) => setShowIds(e.target.checked)}
                                />
                            }
                            label="Show ids"
                            sx={{ ml: 0.5 }}
                            slotProps={{ typography: { variant: "body2" } }}
                        />
                        <TablePagination
                            component="div"
                            sx={{ flexGrow: 1 }}
                            rowsPerPageOptions={paginationController.rowsPerPageOptions}
                            count={paginationController.count}
                            rowsPerPage={paginationController.rowsPerPage}
                            page={paginationController.page}
                            onPageChange={paginationController.changePage}
                            onRowsPerPageChange={paginationController.changeRowsPerPage}
                        />
                    </Stack>
                </TableCell>
            </TableRow>
        </TableFooter>
    );
};
export default Pagination;
