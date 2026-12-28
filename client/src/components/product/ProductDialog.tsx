import { FC, useEffect, useMemo, useState } from "react";
import { ModalTypeEnum, ProductJson } from "../../model/PersofiModels";
import { getActionButton } from "../common/Utilities";
import {
    Alert,
    Autocomplete,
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
    useAddProduct,
    useUpdateProduct,
    useDeleteProduct,
    useDeactivateProduct,
} from "../../hooks/useProducts";
import { useCategories } from "../../hooks/useCategories";
import { ApiError } from "../../api/TransactionsApi";

interface ProductDialogProps {
    selectedProduct: ProductJson;
    dialogType: ModalTypeEnum;
    openDialog: boolean;
    closeDialog: () => void;
}

export const ProductDialog: FC<ProductDialogProps> = ({
    selectedProduct,
    dialogType,
    openDialog,
    closeDialog,
}) => {
    const [productName, setProductName] = useState<string>("");
    const [isActive, setIsActive] = useState<boolean>(true);
    const [categoryId, setCategoryId] = useState<number>(0);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { mutateAsync: addProduct } = useAddProduct();
    const { mutateAsync: updateProduct } = useUpdateProduct();
    const { mutateAsync: deleteProduct } = useDeleteProduct();
    const { mutateAsync: deactivateProduct } = useDeactivateProduct();

    const { data: categoriesData } = useCategories();
    const categories = categoriesData || [];

    const categoryOptions = useMemo(() => {
        return categories.filter((c) => c.active).map((c) => ({ label: c.name, value: c.id }));
    }, [categories]);

    useEffect(() => {
        setProductName(selectedProduct.name ?? "");
        setIsActive(selectedProduct.active ?? true);
        setCategoryId(selectedProduct.categoryId ?? 0);
        setFailure(null);
    }, [selectedProduct, dialogType, openDialog]);

    const handleSubmit = async () => {
        if (dialogType !== ModalTypeEnum.DELETE && (productName.trim() === "" || !categoryId)) {
            setFailure("Enter the product's name and choose its category.");
            return;
        }

        setIsLoading(true);
        setFailure(null);
        try {
            if (dialogType === ModalTypeEnum.ADD) {
                await addProduct({
                    id: 0,
                    name: productName.trim(),
                    active: isActive,
                    categoryId: categoryId,
                    variants: [],
                });
            } else if (dialogType === ModalTypeEnum.UPDATE) {
                // Saved as inactive, its variants are deactivated with it by the server.
                await updateProduct({
                    id: selectedProduct.id,
                    name: productName.trim(),
                    active: isActive,
                    categoryId: categoryId,
                    variants: selectedProduct.variants ?? [],
                });
            } else if (dialogType === ModalTypeEnum.DELETE) {
                try {
                    await deleteProduct(selectedProduct);
                } catch (err) {
                    if (!(err instanceof ApiError) || err.code !== "PRODUCT_IN_USE") throw err;
                    // Past items must keep their variant: deactivate it all instead.
                    await deactivateProduct(selectedProduct.id);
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
        setProductName("");
        setCategoryId(0);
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
                {dialogType} Product: {selectedProduct.name}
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
                            value={productName}
                            onChange={(e) => setProductName(e.target.value)}
                            placeholder={"e.g., Olive Oil"}
                        />

                        <FormLabel>Category</FormLabel>
                        <Autocomplete
                            options={categoryOptions}
                            getOptionLabel={(opt) => opt.label}
                            value={categoryOptions.find((o) => o.value === categoryId) ?? null}
                            onChange={(e, nv) => setCategoryId(nv?.value ?? 0)}
                            renderInput={(params) => <TextField {...params} fullWidth />}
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
                    `${dialogType} Product`,
                    productName === "" || isLoading,
                )}
                <Button variant="outlined" onClick={closeDialog}>
                    Cancel
                </Button>
            </DialogActions>
        </Dialog>
    );
};
