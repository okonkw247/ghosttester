import type { Metadata } from "next";
import { ScanScreen } from "../../../components/ScanScreen";

export const metadata: Metadata = {
  title: "Scan · GhostTester",
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ScanScreen id={id} />;
}
