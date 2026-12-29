import { FC, useEffect, useMemo, useState } from "react";
import { ModalTypeEnum, ProductVariantJson, UintTypeEnum } from "../../model/PersofiModels";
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
    useProducts,
    useAddVariant,
    useUpdateVariant,
    useDeleteVariant,
    useDeactivateVariant,
} from "../../hooks/useProducts";
import { ApiError } from "../../api/TransactionsApi";

interface ProductVariantDialogProps {
    selectedVariant: ProductVariantJson;
    dialogType: ModalTypeEnum;
    openDialog: boolean;
    closeDialog: () => void;
}

export const ProductVariantDialog: FC<ProductVariantDialogProps> = ({
    selectedVariant,
    dialogType,
    openDialog,
    closeDialog,
}) => {
    const [productId, setProductId] = useState<number | null>(null);
    const [unitSize, setUnitSize] = useState<string>("");
    const [unitType, setUnitType] = useState<UintTypeEnum | null>(null);
    const [description, setDescription] = useState<string>("");
    const [isActive, setIsActive] = useState<boolean>(true);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { mutateAsync: addVariant } = useAddVariant();
    const { mutateAsync: updateVariant } = useUpdateVariant();
    const { mutateAsync: deleteVariant } = useDeleteVariant();
    const { mutateAsync: deactivateVariant } = useDeactivateVariant();

    const { data: productsData } = useProducts();
    const products = productsData || [];

    const productOptions = useMemo(() => {
        return products.filter((p) => p.active).map((p) => ({ label: p.name, value: p.id }));
    }, [products]);

    useEffect(() => {
        setProductId(selectedVariant.productId ?? null);
        setUnitSize(String(selectedVariant.unitSize ?? 0));
        setUnitType(selectedVariant.unitType ?? UintTypeEnum.KG);
        setDescription(selectedVariant.description ?? "");
        setIsActive(selectedVariant.active ?? true);
        setFailure(null);
    }, [selectedVariant, dialogType, openDialog]);

    const handleSubmit = async () => {
        setFailure(null);
        try {
            if (dialogType === ModalTypeEnum.DELETE) {
                setIsLoading(true);
                try {
                    await deleteVariant(selectedVariant);
                } catch (err) {
                    if (!(err instanceof ApiError) || err.code !== "VARIANT_IN_USE") throw err;
                    // Past items must keep it: deactivate it instead.
                    await deactivateVariant(selectedVariant.id);
                }
            } else {
                // Stays text: the server checks the exact digits typed.
                const size = unitSize.trim().replace(",", ".");
                const missing = [
                    !productId && "a product",
                    !(/^\d+(\.\d+)?$/.test(size) && /[1-9]/.test(size)) &&
                        "a size above zero (like 1.5)",
                    !unitType && "a unit",
                    description.trim() === "" && "a description",
                ].filter(Boolean);
                if (!productId || !unitType || missing.length > 0) {
                    setFailure(`Enter ${missing.join(", ")}.`);
                    return;
                }
                setIsLoading(true);
                const values = {
                    productId,
                    unitSize: size,
                    unitType,
                    description: description.trim(),
                    active: isActive,
                };
                if (dialogType === ModalTypeEnum.ADD) await addVariant({ id: 0, ...values });
                else await updateVariant({ id: selectedVariant.id, ...values });
            }
            closeDialog();
        } catch (err) {
            setFailure(err instanceof Error ? err.message : String(err));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <Dialog open={openDialog} onClose={closeDialog} fullWidth maxWidth="sm">
            <DialogTitle>
                {dialogType === ModalTypeEnum.ADD && "Add Variation"}
                {dialogType === ModalTypeEnum.UPDATE && "Edit Variation"}
                {dialogType === ModalTypeEnum.DELETE && "Delete Variation"}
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
                        <FormLabel>Product</FormLabel>
                        <Autocomplete
                            options={productOptions}
                            getOptionLabel={(opt) => opt.label}
                            value={productOptions.find((o) => o.value === productId) ?? null}
                            onChange={(e, nv) => setProductId(nv?.value ?? null)}
                            renderInput={(params) => (
                                <TextField {...params} fullWidth placeholder="Search product..." />
                            )}
                        />

                        <FormLabel>Unit Size</FormLabel>
                        <TextField
                            fullWidth
                            value={unitSize}
                            onChange={(e) => setUnitSize(e.target.value)}
                            placeholder={"e.g., 1.5"}
                            slotProps={{
                                htmlInput: {
                                    inputMode: "decimal",
                                    autoComplete: "off",
                                    "aria-label": "Unit Size",
                                },
                            }}
                        />

                        <FormLabel>Unit Type</FormLabel>
                        <Autocomplete
                            fullWidth
                            options={[
                                UintTypeEnum.KG,
                                UintTypeEnum.G,
                                UintTypeEnum.L,
                                UintTypeEnum.ML,
                                UintTypeEnum.PACK,
                                UintTypeEnum.PIECE,
                            ]}
                            getOptionLabel={(opt) => opt}
                            value={unitType}
                            onChange={(event: React.SyntheticEvent, nv: UintTypeEnum | null) =>
                                setUnitType(nv)
                            }
                            renderInput={(params) => <TextField {...params} fullWidth />}
                        />

                        <FormLabel>Description</FormLabel>
                        <TextField
                            fullWidth
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder={"e.g., Extra virgin glass bottle"}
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
                {getActionButton(dialogType, handleSubmit, `${dialogType} Variant`, isLoading)}
                <Button variant="outlined" onClick={closeDialog}>
                    Cancel
                </Button>
            </DialogActions>
        </Dialog>
    );
};
