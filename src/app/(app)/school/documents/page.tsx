import { prisma } from "@/lib/db/prisma";
import { requireUserId } from "@/lib/auth/require-user";
import { listDocumentImports } from "@/lib/school/document-import-actions";
import { DocumentImportPanel } from "@/components/school/document-import-panel";

export default async function DocumentsPage() {
  const userId = await requireUserId();
  const [imports, subjects] = await Promise.all([
    listDocumentImports(),
    prisma.subject.findMany({ where: { userId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
      <p className="mt-1 text-muted">
        Hand over a PDF you already revise from — slides, a definitions pack, a revision guide — and it is read into
        notes you can keep, with the flashcards in it going straight into your deck.
      </p>
      <div className="mt-6">
        <DocumentImportPanel initial={imports} subjects={subjects} />
      </div>
    </div>
  );
}
