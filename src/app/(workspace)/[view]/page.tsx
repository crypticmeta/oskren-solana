import { notFound } from "next/navigation";

export default async function Page({
  params,
}: {
  params: Promise<{ view: string }>;
}) {
  const { view } = await params;
  if (!["rules", "plans", "activity"].includes(view)) notFound();
  return null;
}
