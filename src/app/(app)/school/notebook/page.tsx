import { prisma } from "@/lib/db/prisma";
import { requireUserId } from "@/lib/auth/require-user";
import { getNotebookPage, openNotebook } from "@/lib/notebook/actions";
import { NotebookPanel } from "@/components/notebook/notebook-panel";

export default async function NotebookPage() {
  const userId = await requireUserId();
  // Opening the notebook makes the first page if there has never been one,
  // so nobody arrives at an empty screen with a button on it.
  const { pages, pageId } = await openNotebook();
  const [page, subjects] = await Promise.all([
    getNotebookPage(pageId),
    prisma.subject.findMany({ where: { userId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <div className="mx-auto flex h-[calc(100dvh-7rem)] max-w-6xl flex-col px-4 py-6 sm:px-6 lg:px-8">
      <div className="mb-4">
        <h1 className="text-2xl font-semibold tracking-tight">Notebook</h1>
        <p className="mt-1 text-muted">
          Your own pages — type them, format them, and draw on top with a pencil or a marker. Everything saves itself
          as you write.
        </p>
      </div>
      <NotebookPanel initialPages={pages} initialPage={page} subjects={subjects} />
    </div>
  );
}
