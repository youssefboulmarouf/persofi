import { PersonJson } from "../model/PersofiModels";
import { apiFailure } from "./apiFailure";

export const fetchPersons = async (): Promise<PersonJson[]> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/persons`);
    if (!res.ok) {
        console.log(res);
        throw new Error("Failed to fetch person");
    }
    return res.json();
};

export const createPerson = async (personJson: PersonJson): Promise<PersonJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/persons`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(personJson),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The person couldn't be saved.");
    }
    return res.json();
};

export const updatePerson = async (personJson: PersonJson): Promise<PersonJson> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/persons/${personJson.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(personJson),
    });
    if (!res.ok) {
        throw await apiFailure(res, "The person couldn't be saved.");
    }
    return res.json();
};

/** Changes only whether it is active, so edits made elsewhere since it was loaded stay. */
export const deactivatePerson = async (id: number): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/persons/${id}/deactivate`, {
        method: "PUT",
    });
    if (!res.ok) throw await apiFailure(res, "The person couldn't be deactivated.");
};

export const deletePerson = async (personJson: PersonJson): Promise<void> => {
    const res = await fetch(`${process.env.REACT_APP_API_BASE_URL}/api/persons/${personJson.id}`, {
        method: "DELETE",
    });
    if (!res.ok) {
        throw await apiFailure(res, "The person couldn't be deleted.");
    }
};
