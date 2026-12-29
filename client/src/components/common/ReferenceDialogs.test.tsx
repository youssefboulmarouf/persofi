// R1-29: the brand, store and person dialogs deactivate what is in use instead of deleting it, and
// say why when a save fails.
import { ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrandDialog } from "../brand/BrandDialog";
import { StoreDialog } from "../store/StoreDialog";
import { PersonDialog } from "../person/PersonDialog";
import { ModalTypeEnum } from "../../model/PersofiModels";

const { ADD, UPDATE, DELETE } = ModalTypeEnum;
const entry = { id: 7, name: "Kirkland", url: "kirkland.example", active: true };
const person = { id: 7, name: "Kirkland", active: true };

type Dialog = (type: ModalTypeEnum, close: () => void) => ReactElement;
const dialogs: Record<string, Dialog> = {
    brand: (dialogType, closeDialog) => (
        <BrandDialog selectedBrand={entry} openDialog {...{ dialogType, closeDialog }} />
    ),
    store: (dialogType, closeDialog) => (
        <StoreDialog selectedStore={entry} openDialog {...{ dialogType, closeDialog }} />
    ),
    person: (dialogType, closeDialog) => (
        <PersonDialog selectedPerson={person} openDialog {...{ dialogType, closeDialog }} />
    ),
};
const sentFor = (kind: string) => (kind === "person" ? person : entry);

/** Every request, reads included: these dialogs decide nothing from loaded transactions. */
let calls: [string, string, any][];
let answer: (method: string) => Response;

const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    calls = [];
    answer = (method) => (method === "DELETE" ? ({ ok: true, status: 204 } as Response) : json({}));
    jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
        const method = init?.method ?? "GET";
        const path = String(input).replace(/^.*\/api/, "");
        calls.push([method, path, init?.body ? JSON.parse(String(init.body)) : null]);
        return answer(method);
    });
});
afterEach(() => jest.restoreAllMocks());

function open(kind: string, type: ModalTypeEnum) {
    const close = jest.fn();
    render(
        <QueryClientProvider client={new QueryClient()}>
            {dialogs[kind](type, close)}
        </QueryClientProvider>,
    );
    return close;
}
const submit = (kind: string, type: ModalTypeEnum) =>
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${type} ${kind}$`, "i") }));
const nameField = () => screen.getByDisplayValue("Kirkland");

describe.each(Object.keys(dialogs))("the %s dialog", (kind) => {
    const code = `${kind.toUpperCase()}_IN_USE`;

    it("deletes what nothing uses, in one request", async () => {
        const close = open(kind, DELETE);
        submit(kind, DELETE);
        await waitFor(() => expect(close).toHaveBeenCalled());
        expect(calls).toEqual([["DELETE", `/${kind}s/7`, null]]);
    });

    it("deactivates what is in use, sending none of its values", async () => {
        answer = (method) =>
            method === "DELETE" ? json({ code, message: "In use." }, 409) : json({});
        const close = open(kind, DELETE);
        submit(kind, DELETE);
        await waitFor(() => expect(close).toHaveBeenCalled());
        expect(calls).toEqual([
            ["DELETE", `/${kind}s/7`, null],
            ["PUT", `/${kind}s/7/deactivate`, null],
        ]);
    });

    it("says when what is in use couldn't be deactivated, and stays open", async () => {
        answer = (method) =>
            method === "DELETE"
                ? json({ code, message: "In use." }, 409)
                : json({ code: "INTERNAL_ERROR", message: "prisma internals" }, 500);
        const close = open(kind, DELETE);
        submit(kind, DELETE);
        expect(await screen.findByRole("alert")).toHaveTextContent(
            `The ${kind} couldn't be deactivated.`,
        );
        expect(close).not.toHaveBeenCalled();
    });

    it("says why it can't be deleted for another reason, without deactivating", async () => {
        answer = () => json({ code: "POSTING_CONFLICT", message: "Please retry." }, 409);
        const close = open(kind, DELETE);
        submit(kind, DELETE);
        expect(await screen.findByRole("alert")).toHaveTextContent("Please retry.");
        expect(close).not.toHaveBeenCalled();
        expect(calls).toHaveLength(1);
    });

    it.each([ADD, UPDATE])("says why it couldn't be saved and keeps the form: %s", async (type) => {
        answer = () => json({ code: "INTERNAL_ERROR", message: "prisma internals" }, 500);
        const close = open(kind, type);
        fireEvent.change(nameField(), { target: { value: "Changed" } });
        submit(kind, type);
        expect(await screen.findByRole("alert")).toHaveTextContent(
            `The ${kind} couldn't be saved.`,
        );
        expect(close).not.toHaveBeenCalled();
        expect(screen.getByDisplayValue("Changed")).toBeInTheDocument();
        // A retry that works clears the message and closes.
        answer = () => json({});
        submit(kind, type);
        await waitFor(() => expect(close).toHaveBeenCalled());
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        const id = type === ADD ? 0 : 7;
        expect(calls[1][2]).toEqual({ ...sentFor(kind), id, name: "Changed" });
    });

    it.each([ADD, UPDATE])("asks for a name that is only spaces: %s", async (type) => {
        const close = open(kind, type);
        fireEvent.change(nameField(), { target: { value: "  " } });
        submit(kind, type);
        expect(await screen.findByRole("alert")).toHaveTextContent(`Enter the ${kind}'s name.`);
        expect(close).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
    });
});

it.each(["brand", "store"])("shows that a %s name is taken, and keeps the form", async (kind) => {
    const message = `There is already a ${kind} named "Kirkland", active or not.`;
    answer = () => json({ code: `${kind.toUpperCase()}_EXISTS`, message }, 409);
    const close = open(kind, ADD);
    submit(kind, ADD);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(close).not.toHaveBeenCalled();
    expect(nameField()).toBeInTheDocument();
});
