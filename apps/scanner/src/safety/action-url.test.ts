import { describe, expect, it } from "vitest";
import { isActionUrl } from "./action-url.js";

describe("isActionUrl: URLs that look like actions", () => {
  it.each([
    "https://example.com/logout",
    "https://example.com/log-out",
    "https://example.com/log_out",
    "https://example.com/logOut",
    "https://example.com/signOut",
    "https://example.com/sign-out/now",
    "https://example.com/users/logoff",
    "https://example.com/account/delete",
    "https://example.com/account/delete/12",
    "https://example.com/items/5/remove",
    "https://example.com/items/5/destroy",
    "https://example.com/unsubscribe?token=abc",
    "https://example.com/newsletter/subscribe",
    "https://example.com/checkout",
    "https://example.com/cart/checkout/step-2",
    "https://example.com/purchase/9",
    "https://example.com/buy-now",
    "https://example.com/pay",
    "https://example.com/payment/start",
    "https://example.com/subscription/cancel",
    "https://example.com/confirm-email/abc123",
    "https://example.com/activate/xyz",
    "https://example.com/donate",
    "https://example.com/withdraw",
    "https://example.com/transfer/funds",
    "https://example.com/upgrade",
    "https://example.com/add-to-cart",
    "https://example.com/addToCart/5",
    "https://example.com/opt-out",
    "https://example.com/?action=delete",
    "https://example.com/?do=logout",
    "https://example.com/?logout=1",
    "https://example.com/page?task=Remove",
    "https://example.com/%6Cogout", // percent-encoded "logout"
    "https://example.com/a/b/c/delete",
  ])("flags %s", (url) => {
    expect(isActionUrl(url)).toBe(true);
  });

  it("treats a URL it cannot parse as an action, so it is never requested", () => {
    expect(isActionUrl("not a url")).toBe(true);
    expect(isActionUrl("")).toBe(true);
  });
});

describe("isActionUrl: ordinary pages", () => {
  it.each([
    "https://example.com/",
    "https://example.com/about",
    "https://example.com/features.html",
    "https://example.com/contact.html",
    "https://example.com/pricing",
    "https://example.com/blog/post/hello-world",
    "https://example.com/blog/2026/12/03/ghost-stories",
    "https://example.com/books/ghost",
    "https://example.com/products?id=5&sort=price",
    "https://example.com/orders", // plural is not the word "order"
    "https://example.com/payments-policy", // "payments" is not "payment"
    "https://example.com/deleted-items", // "deleted" is not "delete"
    "https://example.com/search?q=ghost+pantry",
    "https://example.com/docs/getting-started",
    "https://example.com/css/style.css",
    "https://example.com/js/home.js",
    "https://example.com/?utm_source=newsletter",
    "https://example.com/?page=2",
    "https://example.com/category/sign",
    "https://example.com/category/out",
  ])("does not flag %s", (url) => {
    expect(isActionUrl(url)).toBe(false);
  });

  it("accepts a URL object as well as a string", () => {
    expect(isActionUrl(new URL("https://example.com/logout"))).toBe(true);
    expect(isActionUrl(new URL("https://example.com/about"))).toBe(false);
  });

  it("does not flag the demo site's own pages and links", () => {
    for (const path of [
      "/",
      "/features.html",
      "/about.html",
      "/contact.html",
      "/pricing-old.html",
    ]) {
      expect(isActionUrl(`https://ghosttester-demo.vercel.app${path}`)).toBe(false);
    }
  });
});
