import { FC, useEffect, useState } from "react";
import { ModalTypeEnum, StoreJson } from "../../model/PersofiModels";
import { getActionButton } from "../common/Utilities";
import {
    Alert,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    Stack,
    Switch,
    TextField,
} from "@mui/material";
import LoadingComponent from "../common/LoadingComponent";
import FormLabel from "../common/FormLabel";
import Button from "@mui/material/Button";
import {
    useAddStore,
    useUpdateStore,
    useDeleteStore,
    useDeactivateStore,
} from "../../hooks/useStores";
import { ApiError } from "../../api/TransactionsApi";

interface StoreDialogProps {
    selectedStore: StoreJson;
    dialogType: ModalTypeEnum;
    openDialog: boolean;
    closeDialog: () => void;
}

export const StoreDialog: FC<StoreDialogProps> = ({
    selectedStore,
    dialogType,
    openDialog,
    closeDialog,
}) => {
    const [storeName, setStoreName] = useState<string>("");
    const [storeUrl, setStoreUrl] = useState<string>("");
    const [isActive, setIsActive] = useState<boolean>(true);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { mutateAsync: addStore } = useAddStore();
    const { mutateAsync: updateStore } = useUpdateStore();
    const { mutateAsync: deleteStore } = useDeleteStore();
    const { mutateAsync: deactivateStore } = useDeactivateStore();

    useEffect(() => {
        setStoreName(selectedStore.name ?? "");
        setStoreUrl(selectedStore.url ?? "");
        setIsActive(selectedStore.active ?? true);
        setFailure(null);
    }, [selectedStore, dialogType, openDialog]);

    const handleSubmit = async () => {
        if (dialogType !== ModalTypeEnum.DELETE && storeName.trim() === "") {
            setFailure("Enter the store's name.");
            return;
        }

        setIsLoading(true);
        setFailure(null);
        try {
            if (dialogType === ModalTypeEnum.ADD) {
                await addStore({
                    id: 0,
                    name: storeName.trim(),
                    url: storeUrl.trim(),
                    active: isActive,
                });
            } else if (dialogType === ModalTypeEnum.UPDATE) {
                await updateStore({
                    id: selectedStore.id,
                    name: storeName.trim(),
                    url: storeUrl.trim(),
                    active: isActive,
                });
            } else if (dialogType === ModalTypeEnum.DELETE) {
                try {
                    await deleteStore(selectedStore);
                } catch (err) {
                    if (!(err instanceof ApiError) || err.code !== "STORE_IN_USE") throw err;
                    // What uses it must keep it: deactivate it instead.
                    await deactivateStore(selectedStore.id);
                }
            }
            emptyForm();
        } catch (err) {
            setFailure(err instanceof Error ? err.message : String(err));
        } finally {
            setIsLoading(false);
        }
    };

    const emptyForm = () => {
        setStoreName("");
        setStoreUrl("");
        setIsActive(true);

        closeDialog();
    };
    return (
        <Dialog
            open={openDialog}
            onClose={() => emptyForm()}
            PaperProps={{ sx: { width: "500px", maxWidth: "500px" } }}
        >
            <DialogTitle sx={{ mt: 2 }}>
                {dialogType} Store: {selectedStore.name}
            </DialogTitle>

            <DialogContent>
                {failure && (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        {failure}
                    </Alert>
                )}
                {isLoading ? (
                    <LoadingComponent message={"Processing..."} />
                ) : (
                    <Stack spacing={2} sx={{ mt: 1 }}>
                        <FormLabel>Name</FormLabel>
                        <TextField
                            fullWidth
                            value={storeName}
                            onChange={(e) => setStoreName(e.target.value)}
                            placeholder={"e.g., Walmart"}
                        />

                        <FormLabel>URL</FormLabel>
                        <TextField
                            fullWidth
                            value={storeUrl}
                            onChange={(e) => setStoreUrl(e.target.value)}
                            placeholder={"e.g., google.com"}
                        />

                        <FormLabel>Active</FormLabel>
                        <Stack direction="row" alignItems="center" spacing={1}>
                            <Switch
                                checked={isActive}
                                onChange={(e) => setIsActive(e.target.checked)}
                            />
                        </Stack>
                    </Stack>
                )}
            </DialogContent>

            <DialogActions>
                {getActionButton(
                    dialogType,
                    handleSubmit,
                    `${dialogType} Store`,
                    storeName === "" || isLoading,
                )}
                <Button variant="outlined" onClick={emptyForm}>
                    Cancel
                </Button>
            </DialogActions>
        </Dialog>
    );
};
