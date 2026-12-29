// R1-25: the category, product and variant dialogs deactivate what is in use instead of deleting
// it, and say why when a save fails.
import { ReactElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CategoryDialog } from "../category/CategoryDialog";
import { ProductDialog } from "./ProductDialog";
import { ProductVariantDialog } from "./ProductVariantDialog";
import { ModalTypeEnum, UintTypeEnum } from "../../model/PersofiModels";

const category = { id: 3, name: "Fruits", active: true, parentCategoryId: 1 };
const variant = {
    id: 9,
    productId: 5,
    unitSize: 1,
    unitType: UintTypeEnum.KG,
    description: "Loose",
    active: true,
};
const product = { id: 5, name: "Pommes", active: true, categoryId: 3, variants: [variant] };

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
        if (method === "GET") return json([]);
        const path = String(input).replace(/^.*\/api/, "");
        calls.push([method, path, init?.body ? JSON.parse(String(init.body)) : null]);
        return answer(method);
    });
});
afterEach(() => jest.restoreAllMocks());

const dialogs: Record<string, (type: ModalTypeEnum, close: () => void) => ReactElement> = {
    category: (dialogType, closeDialog) => (
        <CategoryDialog selectedCategory={category} openDialog {...{ dialogType, closeDialog }} />
    ),
    product: (dialogType, closeDialog) => (
        <ProductDialog selectedProduct={product} openDialog {...{ dialogType, closeDialog }} />
    ),
    variant: (dialogType, closeDialog) => (
        <ProductVariantDialog
            selectedVariant={variant}
            openDialog
            {...{ dialogType, closeDialog }}
        />
    ),
};

function open(element: (type: ModalTypeEnum, close: () => void) => ReactElement, type: string) {
    const client = new QueryClient();
    client.setQueryData(["categories"], [category]);
    client.setQueryData(["products"], [product]);
    const close = jest.fn();
    render(
        <QueryClientProvider client={client}>
            {element(type as ModalTypeEnum, close)}
        </QueryClientProvider>,
    );
    return close;
}
const submit = (type: string) =>
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${type} `, "i") }));

const paths: Record<string, string> = {
    category: "/categories/3",
    product: "/products/5",
    variant: "/variants/9",
};
const kinds = Object.keys(dialogs);

it.each(kinds)("deletes a %s nothing uses, in one request", async (kind) => {
    const close = open(dialogs[kind], ModalTypeEnum.DELETE);
    submit(ModalTypeEnum.DELETE);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([["DELETE", paths[kind], null]]);
});

// One request without the loaded values: they may be older than what is stored (R1-25-F2, F3).
it.each([
    ["category", "CATEGORY_IN_USE"],
    ["product", "PRODUCT_IN_USE"],
    ["variant", "VARIANT_IN_USE"],
])("deactivates a %s that is in use, sending none of its values", async (kind, code) => {
    answer = (method) => (method === "DELETE" ? json({ code, message: "In use." }, 409) : json({}));
    const close = open(dialogs[kind], ModalTypeEnum.DELETE);
    submit(ModalTypeEnum.DELETE);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([
        ["DELETE", paths[kind], null],
        ["PUT", `${paths[kind]}/deactivate`, null],
    ]);
});

it.each(kinds)("says that a %s in use couldn't be deactivated, and stays open", async (kind) => {
    const code = `${kind.toUpperCase()}_IN_USE`;
    answer = (method) =>
        method === "DELETE"
            ? json({ code, message: "In use." }, 409)
            : json({ code: "INTERNAL_ERROR", message: "prisma internals" }, 500);
    const close = open(dialogs[kind], ModalTypeEnum.DELETE);
    submit(ModalTypeEnum.DELETE);
    expect(await screen.findByRole("alert")).toHaveTextContent(
        `The ${kind} couldn't be deactivated.`,
    );
    expect(close).not.toHaveBeenCalled();
});

it("deactivates a product by hand in one request", async () => {
    const close = open(dialogs.product, ModalTypeEnum.UPDATE);
    fireEvent.click(screen.getByRole("switch"));
    submit(ModalTypeEnum.UPDATE);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([["PUT", "/products/5", { ...product, active: false }]]);
});

it.each(kinds)("says why a %s can't be deleted, and stays open", async (kind) => {
    answer = () => json({ code: "POSTING_CONFLICT", message: "Please retry." }, 409);
    const close = open(dialogs[kind], ModalTypeEnum.DELETE);
    submit(ModalTypeEnum.DELETE);
    expect(await screen.findByRole("alert")).toHaveTextContent("Please retry.");
    expect(close).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
});

it.each(kinds)("says that a %s couldn't be saved, and keeps the form", async (kind) => {
    answer = () => json({ code: "INTERNAL_ERROR", message: "prisma internals" }, 500);
    const close = open(dialogs[kind], ModalTypeEnum.UPDATE);
    submit(ModalTypeEnum.UPDATE);
    expect(await screen.findByRole("alert")).toHaveTextContent(`The ${kind} couldn't be saved.`);
    expect(close).not.toHaveBeenCalled();
    const kept = { category: "Fruits", product: "Pommes", variant: "Loose" }[kind]!;
    expect(screen.getByDisplayValue(kept)).toBeInTheDocument();
});

it("shows the server's reason for a repeated size", async () => {
    answer = () => json({ code: "VARIANT_EXISTS", message: "Already has a 1 Kg variant." }, 409);
    open(dialogs.variant, ModalTypeEnum.UPDATE);
    submit(ModalTypeEnum.UPDATE);
    expect(await screen.findByRole("alert")).toHaveTextContent("Already has a 1 Kg variant.");
});

// R1-27: what the server refuses is explained, whether adding or editing.
it.each([
    [
        "category",
        ModalTypeEnum.ADD,
        "CATEGORY_EXISTS",
        'There is already a category named "Fruits".',
    ],
    [
        "category",
        ModalTypeEnum.UPDATE,
        "CATEGORY_EXISTS",
        'There is already a category named "Fruits".',
    ],
    [
        "category",
        ModalTypeEnum.UPDATE,
        "CATEGORY_LOOP",
        "Food can't go under Fruits, which is inside it.",
    ],
    ["product", ModalTypeEnum.ADD, "PRODUCT_EXISTS", 'There is already a product named "Pommes".'],
    [
        "product",
        ModalTypeEnum.UPDATE,
        "PRODUCT_EXISTS",
        'There is already a product named "Pommes".',
    ],
])("shows why a %s is refused (%s, %s), and keeps the form", async (kind, type, code, message) => {
    answer = () => json({ code, message }, 409);
    const close = open(dialogs[kind], type);
    submit(type);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(close).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(screen.getByDisplayValue(kind === "category" ? "Fruits" : "Pommes")).toBeInTheDocument();
});

it("says what a variant is missing instead of ignoring the button", async () => {
    const empty = { ...variant, id: 0, unitSize: 0, description: " " };
    open(
        (dialogType, closeDialog) => (
            <ProductVariantDialog
                selectedVariant={empty}
                openDialog
                {...{ dialogType, closeDialog }}
            />
        ),
        ModalTypeEnum.ADD,
    );
    submit(ModalTypeEnum.ADD);
    expect(await screen.findByRole("alert")).toHaveTextContent(
        "Enter a size above zero (like 1.5), a description.",
    );
    expect(calls).toEqual([]);
});

it("deletes a variant that has no description", async () => {
    const close = open(
        (dialogType, closeDialog) => (
            <ProductVariantDialog
                selectedVariant={{ ...variant, description: null as any }}
                openDialog
                {...{ dialogType, closeDialog }}
            />
        ),
        ModalTypeEnum.DELETE,
    );
    submit(ModalTypeEnum.DELETE);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([["DELETE", "/variants/9", null]]);
});

it("says that a product needs a category", async () => {
    open(
        (dialogType, closeDialog) => (
            <ProductDialog
                selectedProduct={{ ...product, id: 0, categoryId: 0, variants: [] }}
                openDialog
                {...{ dialogType, closeDialog }}
            />
        ),
        ModalTypeEnum.ADD,
    );
    submit(ModalTypeEnum.ADD);
    expect(await screen.findByRole("alert")).toHaveTextContent("choose its category");
    expect(calls).toEqual([]);
});

const sizeField = () => screen.getByRole("textbox", { name: "Unit Size" });
const typeSize = (value: string) => fireEvent.change(sizeField(), { target: { value } });

it.each(["g", "mL"])("offers %s as a unit and saves the size as typed (R1-26)", async (unit) => {
    const close = open(dialogs.variant, ModalTypeEnum.UPDATE);
    typeSize("355");
    fireEvent.mouseDown(screen.getByDisplayValue("Kg"));
    fireEvent.click(await screen.findByRole("option", { name: unit }));
    submit(ModalTypeEnum.UPDATE);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(calls).toEqual([
        ["PUT", "/variants/9", { ...variant, unitSize: "355", unitType: unit }],
    ]);
});

// Adding and editing follow the same size rules (R1-26 review F3).
describe.each([
    [ModalTypeEnum.ADD, "POST", "/variants", 0],
    [ModalTypeEnum.UPDATE, "PUT", "/variants/9", 9],
])("the size in the %s variant dialog", (type, method, path, id) => {
    it.each([
        ["355", "355"],
        ["0.01", "0.01"],
        ["1.89", "1.89"],
        [" 1,5 ", "1.5"],
        // More digits than a number holds: the server must see them to refuse them.
        ["1.00000000000000001", "1.00000000000000001"],
        ["99999999.990000001", "99999999.990000001"],
    ])("sends %p with every digit typed", async (typed, sent) => {
        const close = open(dialogs.variant, type);
        typeSize(typed);
        submit(type);
        await waitFor(() => expect(close).toHaveBeenCalled());
        expect(calls).toEqual([[method, path, { ...variant, id, unitSize: sent }]]);
    });

    it.each(["", "0", "0.00", "-1", "abc", "1e2", "0x10", "1.2.3"])(
        "refuses %p, says why and keeps it",
        async (typed) => {
            const close = open(dialogs.variant, type);
            typeSize(typed);
            submit(type);
            expect(await screen.findByRole("alert")).toHaveTextContent("Enter a size above zero");
            expect(sizeField()).toHaveValue(typed);
            expect(close).not.toHaveBeenCalled();
            expect(calls).toEqual([]);
        },
    );

    it("shows why the server refuses a size, and keeps it as typed", async () => {
        const message = "The size can have at most two decimals.";
        answer = () => json({ code: "VALIDATION_ERROR", field: "unitSize", message }, 400);
        const close = open(dialogs.variant, type);
        typeSize("1.00000000000000001");
        submit(type);
        expect(await screen.findByRole("alert")).toHaveTextContent(message);
        expect(close).not.toHaveBeenCalled();
        expect(sizeField()).toHaveValue("1.00000000000000001");
    });
});
