import React from "react";
import Typography from "@mui/material/Typography";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@mui/material";
import EditButton from "../common/buttons/EditButton";
import DeleteButton from "../common/buttons/DeleteButton";
import { usePaginationController } from "../common/usePaginationController";
import Pagination from "../common/Pagination";
import { IdCell } from "../common/showIds";
import IconButton from "@mui/material/IconButton";
import CheckIcon from "@mui/icons-material/Check";
import ClearIcon from "@mui/icons-material/Clear";
import { AccountJson, BalanceJson, ModalTypeEnum } from "../../model/PersofiModels";
import LoadingComponent from "../common/LoadingComponent";

interface AccountsListProps {
    accounts: AccountJson[];
    balances: BalanceJson[];
    openDialogWithType: (type: ModalTypeEnum, account: AccountJson) => void;
    isLoading: boolean;
}

export const AccountsList: React.FC<AccountsListProps> = ({
    accounts,
    balances,
    openDialogWithType,
    isLoading,
}) => {
    const paginationController = usePaginationController<AccountJson>(accounts);

    if (isLoading) return <LoadingComponent message="Loading Accounts" />;
    if (accounts.length === 0) return <Typography>No Account Found</Typography>;

    const getBalance = (accountId: number) => {
        const accBalances = balances.filter((b) => b.accountId === accountId);
        if (accBalances.length === 0) return 0;
        // Sort by id DESC — balance rows are append-only, highest id = most recent
        accBalances.sort((a, b) => b.id - a.id);
        return accBalances[0].amount;
    };

    return (
        <Table>
            <TableHead>
                <TableRow>
                    <IdCell>
                        <Typography variant="h6" fontSize="14px">
                            Id
                        </Typography>
                    </IdCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Account Name
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Account Type
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Currency
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Current Balance
                        </Typography>
                    </TableCell>
                    <TableCell>
                        <Typography variant="h6" fontSize="14px">
                            Active
                        </Typography>
                    </TableCell>
                    <TableCell align="right">
                        <Typography variant="h6" fontSize="14px">
                            Actions
                        </Typography>
                    </TableCell>
                </TableRow>
            </TableHead>
            <TableBody>
                {paginationController.data.map((account) => (
                    <TableRow key={account.id}>
                        <IdCell>{account.id}</IdCell>
                        <TableCell>{account.name}</TableCell>
                        <TableCell>{account.accountType}</TableCell>
                        <TableCell>{account.currency}</TableCell>
                        <TableCell>{getBalance(account.id)}</TableCell>
                        <TableCell>
                            <IconButton color={account.active ? "success" : "error"}>
                                {account.active ? (
                                    <CheckIcon width={22} />
                                ) : (
                                    <ClearIcon width={22} />
                                )}
                            </IconButton>
                        </TableCell>
                        <TableCell align="right">
                            <EditButton
                                tooltipText={"Update Account"}
                                openDialogWithType={() =>
                                    openDialogWithType(ModalTypeEnum.UPDATE, account)
                                }
                            />
                            <DeleteButton
                                tooltipText={"Delete Account"}
                                openDialogWithType={() =>
                                    openDialogWithType(ModalTypeEnum.DELETE, account)
                                }
                            />
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
            <Pagination paginationController={paginationController} />
        </Table>
    );
};
