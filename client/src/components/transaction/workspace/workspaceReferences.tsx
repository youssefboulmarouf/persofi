import { FC, ReactNode, createContext, useContext } from "react";
import { useAccounts } from "../../../hooks/useAccounts";
import { useStores } from "../../../hooks/useStores";
import { usePersons } from "../../../hooks/usePersons";
import { useCategories } from "../../../hooks/useCategories";
import { useProducts } from "../../../hooks/useProducts";
import { useBrands } from "../../../hooks/useBrands";

// Reference data for the workspace (R1-19): fetched once at the top of the workspace and handed
// down, instead of each nested form and view subscribing to the same lists again.

export interface WorkspaceReferences {
    accounts: ReturnType<typeof useAccounts>;
    stores: ReturnType<typeof useStores>;
    persons: ReturnType<typeof usePersons>;
    categories: ReturnType<typeof useCategories>;
    products: ReturnType<typeof useProducts>;
    brands: ReturnType<typeof useBrands>;
}

const ReferencesContext = createContext<WorkspaceReferences | null>(null);

export const WorkspaceReferencesProvider: FC<{ children: ReactNode }> = ({ children }) => {
    const references: WorkspaceReferences = {
        accounts: useAccounts(),
        stores: useStores(),
        persons: usePersons(),
        categories: useCategories(),
        products: useProducts(),
        brands: useBrands(),
    };
    return <ReferencesContext.Provider value={references}>{children}</ReferencesContext.Provider>;
};

/** The workspace's reference data, with each list's loading and error state. */
export function useWorkspaceReferences(): WorkspaceReferences {
    const references = useContext(ReferencesContext);
    if (!references) {
        // A form outside the workspace would silently subscribe again; fail loudly instead.
        throw new Error("useWorkspaceReferences must be used inside WorkspaceReferencesProvider");
    }
    return references;
}
