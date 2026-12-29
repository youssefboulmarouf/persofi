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
import { ModalTypeEnum, PersonJson } from "../../model/PersofiModels";
import {
    useAddPerson,
    useUpdatePerson,
    useDeletePerson,
    useDeactivatePerson,
} from "../../hooks/usePersons";
import { ApiError } from "../../api/TransactionsApi";

interface PersonDialogProps {
    selectedPerson: PersonJson;
    dialogType: ModalTypeEnum;
    openDialog: boolean;
    closeDialog: () => void;
}

export const PersonDialog: FC<PersonDialogProps> = ({
    selectedPerson,
    dialogType,
    openDialog,
    closeDialog,
}) => {
    const [personName, setPersonName] = useState<string>("");
    const [isActive, setIsActive] = useState<boolean>(true);
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [failure, setFailure] = useState<string | null>(null);

    const { mutateAsync: addPerson } = useAddPerson();
    const { mutateAsync: updatePerson } = useUpdatePerson();
    const { mutateAsync: deletePerson } = useDeletePerson();
    const { mutateAsync: deactivatePerson } = useDeactivatePerson();

    useEffect(() => {
        setPersonName(selectedPerson.name ?? "");
        setIsActive(selectedPerson.active ?? true);
        setFailure(null);
    }, [selectedPerson, dialogType, openDialog]);

    const emptyForm = () => {
        setPersonName("");
        setIsActive(true);

        closeDialog();
    };

    const handleSubmit = async () => {
        if (dialogType !== ModalTypeEnum.DELETE && personName.trim() === "") {
            setFailure("Enter the person's name.");
            return;
        }

        setIsLoading(true);
        setFailure(null);
        try {
            if (dialogType === ModalTypeEnum.ADD) {
                await addPerson({
                    id: 0,
                    name: personName.trim(),
                    active: isActive,
                });
            } else if (dialogType === ModalTypeEnum.UPDATE) {
                await updatePerson({
                    id: selectedPerson.id,
                    name: personName.trim(),
                    active: isActive,
                });
            } else if (dialogType === ModalTypeEnum.DELETE) {
                try {
                    await deletePerson(selectedPerson);
                } catch (err) {
                    if (!(err instanceof ApiError) || err.code !== "PERSON_IN_USE") throw err;
                    // What uses them must keep them: deactivate them instead.
                    await deactivatePerson(selectedPerson.id);
                }
            }
            emptyForm();
        } catch (err) {
            setFailure(err instanceof Error ? err.message : String(err));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <Dialog
            open={openDialog}
            onClose={() => emptyForm()}
            PaperProps={{ sx: { width: "500px", maxWidth: "500px" } }}
        >
            <DialogTitle sx={{ mt: 2 }}>
                {dialogType} Person: {selectedPerson.name}
            </DialogTitle>
            <DialogContent>
                {failure && (
                    <Alert severity="error" sx={{ mb: 2 }}>
                        {failure}
                    </Alert>
                )}
                {isLoading ? (
                    <LoadingComponent message={"Loading Persons..."} />
                ) : (
                    <Stack spacing={2}>
                        <FormLabel>Id</FormLabel>
                        <TextField
                            fullWidth
                            value={selectedPerson.id === 0 ? "" : selectedPerson.id}
                            disabled
                        />

                        <FormLabel>Name</FormLabel>
                        <TextField
                            fullWidth
                            value={personName}
                            onChange={(e) => setPersonName(e.target.value)}
                            disabled={dialogType === ModalTypeEnum.DELETE}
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
                    `${dialogType} Person`,
                    personName === "" || isLoading,
                )}
                <Button variant="outlined" onClick={emptyForm}>
                    Cancel
                </Button>
            </DialogActions>
        </Dialog>
    );
};
