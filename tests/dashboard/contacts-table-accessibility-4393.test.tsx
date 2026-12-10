// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/tenant/contacts",
}));
vi.mock("@/hooks/use-open-create-param", () => ({
  useOpenCreateParam: () => {},
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/components/tenant/import-modal", () => ({ default: () => null }));

import TenantContactsClient from "@/components/tenant/contacts-client";

const permissions = {
  canCreate: true,
  canEdit: true,
  canDelete: true,
  canViewAll: true,
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [], total: 0 }),
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("contacts table accessibility (#4393)", () => {
  it("has an accessible caption, scoped column headers, keyboard-navigable contact links, and labelled search", () => {
    render(
      <TenantContactsClient
        initialContacts={[
          {
            id: "c1",
            first_name: "Ada",
            last_name: "Lovelace",
            email: "ada@example.com",
          },
        ]}
        companies={[]}
        teamMembers={[]}
        permissions={permissions}
        tenantId="t1"
        userId="u1"
        defaultView="list"
      />,
    );

    expect(screen.getByRole("table", { name: "Contacts" })).toBeTruthy();
    for (const name of [
      "Contact",
      "Company",
      "Email & Phone",
      "Status",
      "Lifecycle",
      "Score",
      "Added",
    ]) {
      const header = screen.getByRole("columnheader", { name });
      expect(header.getAttribute("scope")).toBe("col");
    }

    const contactLink = screen.getByRole("link", { name: "Ada Lovelace" });
    expect(contactLink.getAttribute("href")).toBe("/tenant/contacts/c1");

    const search = screen.getByRole("textbox", {
      name: "Search contacts by name, email, company",
    });
    fireEvent.change(search, { target: { value: "Ada" } });
    expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();
  });
});
