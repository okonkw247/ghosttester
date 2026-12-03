import { HomeScreen } from "../components/HomeScreen";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ url?: string | string[] }>;
}) {
  const { url } = await searchParams;
  // Prefill only. The scanner decides whether the address may be scanned.
  const initialUrl = typeof url === "string" ? url.slice(0, 2048) : "";
  return <HomeScreen initialUrl={initialUrl} />;
}
