// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { fail, ok } from "@mains/contracts/service-response";
import { baseApi } from "@/lib/redux/api/baseApi";
import { resetTransport, setTransport } from "@/lib/transport";
import { ProfileSection } from "./profile-section";

const originalUrl = "https://example.com/original.jpg";
const localAvatar = `mains-avatar:${"a".repeat(32)}.png`;
const image = new File(["selected image"], "avatar.png", { type: "image/png" });

async function mountProfile() {
  let account = { id: "one", displayName: "Alex", avatarUrl: originalUrl };
  const update = vi.fn(async (payload) => {
    account = {
      ...account,
      displayName: payload.displayName ?? account.displayName,
      avatarUrl: payload.avatarImage ? localAvatar : payload.avatarUrl ?? account.avatarUrl,
    };
    return ok(account);
  });
  const sign = vi.fn(async () => ok("mains-localimg://image?avatar=1"));
  vi.stubGlobal("api", { imageProxy: { sign } });
  setTransport({
    kind: "test",
    async invoke(channel, args) {
      if (channel === CHANNELS.account.get) return ok(account);
      if (channel === CHANNELS.account.update) return update(args?.[0]);
      throw new Error(`Unexpected channel ${channel}`);
    },
    subscribe: () => () => {},
    status: () => "connected",
    onStatusChange: () => () => {},
  });
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
  render(<Provider store={store}><ProfileSection /></Provider>);
  const picker = await screen.findByLabelText<HTMLInputElement>("Choose image file");
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  const url = screen.getByRole<HTMLInputElement>("textbox", { name: "Avatar URL" });
  return { user: userEvent.setup(), update, sign, picker, save, url };
}

afterEach(() => {
  cleanup();
  resetTransport();
  vi.unstubAllGlobals();
});

it("previews an upload, retries a failed save, then shows the stored avatar", async () => {
  const { user, update, sign, picker, save, url } = await mountProfile();
  const button = screen.getByRole("button", { name: "Upload profile picture" });
  const avatar = screen.getByRole("form").querySelector("img")!;
  expect(button.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const openPicker = vi.spyOn(picker, "click");
  await user.click(button);
  expect(openPicker).toHaveBeenCalledOnce();
  await user.upload(picker, image);
  await screen.findByPlaceholderText(image.name);
  expect(avatar.src).toBe(`data:image/png;base64,${btoa("selected image")}`);
  expect(url.value).toBe("");
  expect(update).not.toHaveBeenCalled();

  update.mockResolvedValueOnce(fail("Save failed"));
  await user.click(save);
  await waitFor(() => expect(save.disabled).toBe(false));
  expect(update).toHaveBeenCalledExactlyOnceWith({ avatarImage: btoa("selected image") });
  expect(screen.getByPlaceholderText(image.name)).toBeTruthy();
  await user.click(save);
  await waitFor(() => expect(sign).toHaveBeenCalledWith(localAvatar));
  expect(save.disabled).toBe(true);
  expect(screen.queryByText("Remove")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Remove profile picture" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Remove profile picture?" });
  expect(update).toHaveBeenCalledTimes(2);
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(update).toHaveBeenLastCalledWith({ avatarUrl: "" });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove profile picture" })).toBeNull());
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(save.disabled).toBe(true);
});

it("confirms discarding an upload without deleting the saved picture", async () => {
  const { user, update, picker, save, url } = await mountProfile();
  await user.upload(picker, image);
  await screen.findByPlaceholderText(image.name);
  await user.click(screen.getByRole("button", { name: "Remove profile picture" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Discard selected picture?" });
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  expect(url.value).toBe(originalUrl);
  expect(save.disabled).toBe(true);
  expect(update).not.toHaveBeenCalled();
  await user.upload(picker, image);
  await screen.findByPlaceholderText(image.name);
  await user.type(url, "https://example.com/new.png");
  await user.click(save);
  expect(update).toHaveBeenCalledExactlyOnceWith({ avatarUrl: "https://example.com/new.png" });
});

it("keeps unsaved name edits separate from picture removal and allows cancel and retry", async () => {
  const { user, update, save, url } = await mountProfile();
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Display Name" });
  await user.type(name, " Smith");
  const remove = screen.getByRole("button", { name: "Remove profile picture" });
  await user.click(remove);
  await user.click(screen.getByRole("button", { name: /Cancel/ }));
  expect(update).not.toHaveBeenCalled();
  expect(url.value).toBe(originalUrl);

  update.mockResolvedValueOnce(fail("Couldn’t remove picture"));
  await user.click(remove);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(update).toHaveBeenCalledExactlyOnceWith({ avatarUrl: "" });
  expect(url.value).toBe(originalUrl);
  await user.click(await screen.findByRole("button", { name: "Delete" }));
  await waitFor(() => expect(url.value).toBe(""));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(name.value).toBe("Alex Smith");
  await user.click(save);
  expect(update).toHaveBeenLastCalledWith({ displayName: "Alex Smith" });
});

it("also asks before saving a cleared avatar URL", async () => {
  const { user, update, save, url } = await mountProfile();
  await user.clear(url);
  await user.click(save);
  expect(screen.getByRole("alertdialog", { name: "Remove profile picture?" })).toBeTruthy();
  expect(update).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(update).toHaveBeenCalledExactlyOnceWith({ avatarUrl: "" });
});
