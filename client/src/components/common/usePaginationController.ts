import { useMemo, useState } from "react";

type RowsPerPageOptions = number | { value: number; label: string };

export interface PaginationController<T> {
    data: T[];
    count: number;
    rowsPerPageOptions: RowsPerPageOptions[];
    rowsPerPage: number;
    page: number;
    changePage: (event: any, newPage: number) => void;
    changeRowsPerPage: (event: any) => void;
}

export const usePaginationController = <T>(listData: T[]): PaginationController<T> => {
    const [rowsPerPage, setRowsPerPage] = useState(10);
    const [page, setPage] = useState(0);
    const [rowsPerPageOptions] = useState<RowsPerPageOptions[]>([
        10,
        25,
        50,
        { label: "All", value: -1 },
    ]);

    const count = listData.length;
    // When the list shrinks (a filter, a deletion), the page may no longer exist: stay on the
    // last page that does, rather than slicing past the end and showing an empty table.
    const lastPage = rowsPerPage > 0 ? Math.max(0, Math.ceil(count / rowsPerPage) - 1) : 0;
    const currentPage = Math.min(page, lastPage);
    if (currentPage !== page) setPage(currentPage);
    const sliceFrom = currentPage * rowsPerPage;
    const sliceTo = currentPage * rowsPerPage + rowsPerPage;

    const data = useMemo(() => {
        return rowsPerPage > 0 ? listData.slice(sliceFrom, sliceTo) : listData;
    }, [listData, sliceFrom, sliceTo, rowsPerPage]);

    const changePage = (event: any, newPage: number) => {
        setPage(newPage);
    };

    const changeRowsPerPage = (event: any) => {
        setRowsPerPage(parseInt(event.target.value, 10));
        setPage(0);
    };

    return {
        data,
        count,
        rowsPerPageOptions,
        rowsPerPage,
        page: currentPage,
        changePage,
        changeRowsPerPage,
    };
};
