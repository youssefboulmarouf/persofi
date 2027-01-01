import { FC, useEffect, useMemo, useState } from "react";
import { CategoryJson, ModalTypeEnum } from "../../model/PersofiModels";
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
import { uniqueName } from "../common/CategoryPicker";
import LoadingComponent from "../common/LoadingComponent";
import FormLabel from "../common/FormLabel";
import Button from "@mui/material/Button";
import {
    useCategories,
    useAddCategory,
    useUpdateCategory,
    useDeleteCategory,
    useDeactivateCategory,
} from "../../hooks/useCategories";
import { ApiError } from "../../api/TransactionsApi";

interface CategoryDialogProps {
    selectedCategory: CategoryJson;
    dialogType: ModalTypeEnum;
    openDialog: boolean;
    closeDialog: () => void;
}

export const CategoryDialog: FC<CategoryDialogProps> = ({
    selectedCategory,
    dialogType,
    openDialog,
    closeDialog,
}) => {
    const [categoryName, setCategoryName] = useState<string>("");
    const [isActive, setIsActive] = useState<boolean>(true);
    const [parent, setParent] = useState<number | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { mutateAsync: addCategory } = useAddCategory();
    const { mutateAsync: updateCategory } = useUpdateCategory();
    const { mutateAsync: deleteCategory } = useDeleteCategory();
    const { mutateAsync: deactivateCategory } = useDeactivateCategory();

    const { data: categoriesData } = useCategories();
    const categories = categoriesData || [];

    const parentOptions = useMemo(() => {
        // Allow selecting no parent (null) or any other category (excluding self when updating)
        const options = categories
            .filter((c) => dialogType !== ModalTypeEnum.UPDATE || c.id !== selectedCategory.id)
            .map((c) => ({ label: uniqueName(c, categories), value: c.id }));
        return [{ label: "No Parent", value: null }, ...options];
    }, [categories, dialogType, selectedCategory.id]);

    useEffect(() => {
        setCategoryName(selectedCategory.name ?? "");
        setIsActive(selectedCategory.active ?? true);
        setParent(selectedCategory.parentCategoryId ?? null);
        setFailure(null);
    }, [selectedCategory, dialogType, openDialog]);

    const handleSubmit = async () => {
        if (categoryName.trim() === "") {
            setFailure("Enter the category's name.");
            return;
        }

        setIsLoading(true);
        setFailure(null);
        try {
            if (dialogType === ModalTypeEnum.ADD) {
                await addCategory({
                    id: 0,
                    name: categoryName.trim(),
                    active: isActive,
                    parentCategoryId: parent,
                });
            } else if (dialogType === ModalTypeEnum.UPDATE) {
                await updateCategory({
                    id: selectedCategory.id,
                    name: categoryName.trim(),
                    active: isActive,
                    parentCategoryId: parent,
                });
            } else if (dialogType === ModalTypeEnum.DELETE) {
                try {
                    await deleteCategory(selectedCategory);
                } catch (err) {
                    if (!(err instanceof ApiError) || err.code !== "CATEGORY_IN_USE") throw err;
                    // What uses it must keep it: deactivate it instead.
                    await deactivateCategory(selectedCategory.id);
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
        setCategoryName("");
        setParent(parentOptions[0].value);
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
                {dialogType} Account: {selectedCategory.name}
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
                            value={categoryName}
                            onChange={(e) => setCategoryName(e.target.value)}
                            placeholder={"e.g., Groceries"}
                        />

                        <FormLabel>Parent Category</FormLabel>
                        <Autocomplete
                            options={parentOptions}
                            getOptionLabel={(opt) => opt.label}
                            value={
                                parent === null
                                    ? parentOptions[0]
                                    : (parentOptions.find((o) => o.value === parent) ??
                                      parentOptions[0])
                            }
                            onChange={(e, newValue) => setParent(newValue?.value ?? null)}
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
                    `${dialogType} Category`,
                    categoryName === "" || isLoading,
                )}
                <Button variant="outlined" onClick={emptyForm}>
                    Cancel
                </Button>
            </DialogActions>
        </Dialog>
    );
};
