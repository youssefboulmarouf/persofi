import { FC, useEffect, useState } from "react";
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
import Button from "@mui/material/Button";
import LoadingComponent from "../common/LoadingComponent";
import FormLabel from "../common/FormLabel";
import { getActionButton } from "../common/Utilities";
import { ModalTypeEnum, BrandJson } from "../../model/PersofiModels";
import {
    useAddBrand,
    useUpdateBrand,
    useDeleteBrand,
    useDeactivateBrand,
} from "../../hooks/useBrands";
import { ApiError } from "../../api/TransactionsApi";

interface BrandDialogProps {
    selectedBrand: BrandJson;
    dialogType: ModalTypeEnum;
    openDialog: boolean;
    closeDialog: () => void;
}

export const BrandDialog: FC<BrandDialogProps> = ({
    selectedBrand,
    dialogType,
    openDialog,
    closeDialog,
}) => {
    const [brandName, setBrandName] = useState<string>("");
    const [brandUrl, setBrandUrl] = useState<string>("");
    const [isActive, setIsActive] = useState<boolean>(true);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { mutateAsync: addBrand } = useAddBrand();
    const { mutateAsync: updateBrand } = useUpdateBrand();
    const { mutateAsync: deleteBrand } = useDeleteBrand();
    const { mutateAsync: deactivateBrand } = useDeactivateBrand();

    useEffect(() => {
        setBrandName(selectedBrand.name ?? "");
        setBrandUrl(selectedBrand.url ?? "");
        setIsActive(selectedBrand.active ?? true);
        setFailure(null);
    }, [selectedBrand, dialogType, openDialog]);

    const handleSubmit = async () => {
        if (dialogType !== ModalTypeEnum.DELETE && brandName.trim() === "") {
            setFailure("Enter the brand's name.");
            return;
        }

        setIsLoading(true);
        setFailure(null);
        try {
            if (dialogType === ModalTypeEnum.ADD) {
                await addBrand({
                    id: 0,
                    name: brandName.trim(),
                    url: brandUrl.trim(),
                    active: isActive,
                });
            } else if (dialogType === ModalTypeEnum.UPDATE) {
                await updateBrand({
                    id: selectedBrand.id,
                    name: brandName.trim(),
                    url: brandUrl.trim(),
                    active: isActive,
                });
            } else if (dialogType === ModalTypeEnum.DELETE) {
                try {
                    await deleteBrand(selectedBrand);
                } catch (err) {
                    if (!(err instanceof ApiError) || err.code !== "BRAND_IN_USE") throw err;
                    // What uses it must keep it: deactivate it instead.
                    await deactivateBrand(selectedBrand.id);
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
        setBrandName("");
        setBrandUrl("");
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
                {dialogType} Brand: {selectedBrand.name}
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
                    <Stack spacing={2}>
                        <FormLabel>Name</FormLabel>
                        <TextField
                            fullWidth
                            value={brandName}
                            onChange={(e) => setBrandName(e.target.value)}
                        />
                        <FormLabel>URL</FormLabel>
                        <TextField
                            fullWidth
                            value={brandUrl}
                            onChange={(e) => setBrandUrl(e.target.value)}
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
                    `${dialogType} Brand`,
                    brandName === "" || isLoading,
                )}
                <Button variant="outlined" onClick={emptyForm}>
                    Cancel
                </Button>
            </DialogActions>
        </Dialog>
    );
};
