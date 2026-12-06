import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HomePage from "./page";

describe("M01 workspace shell", () => {
  it("introduces contacts and accounts without implying service data is available", () => {
    render(<HomePage />);

    expect(
      screen.getByRole("heading", { name: "Make every relationship count." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "People" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Accounts" })).toBeInTheDocument();
    expect(screen.getAllByText("Data service in progress")).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent(
      "M01 foundation is underway",
    );
  });
});
