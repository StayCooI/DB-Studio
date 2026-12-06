import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BUNDLED_DOCUMENTS_BY_ID, type BundledDocumentEntry } from '@/data/bundledDocuments';
import type { PersonalDocumentRecord } from '@/types/spec';
import { listPersonalDocuments, observePersonalDocuments } from '@/lib/personalDocumentLibrary';

interface PersonalDocumentContextValue {
  documents: PersonalDocumentRecord[];
  docsByMaterialId: Record<string, PersonalDocumentRecord>;
  bundledByMaterialId: Record<string, BundledDocumentEntry>;
  hasAvailableDocument: (materialId: string | null | undefined) => boolean;
  openManagerDialog: (targetMaterialId?: string) => void;
  closeManagerDialog: () => void;
  managerOpen: boolean;
  managerTargetMaterialId: string | undefined;
}

const noop = () => {};

const PersonalDocumentContext = createContext<PersonalDocumentContextValue>({
  documents: [],
  docsByMaterialId: {},
  bundledByMaterialId: BUNDLED_DOCUMENTS_BY_ID,
  hasAvailableDocument: (id) => Boolean(id && BUNDLED_DOCUMENTS_BY_ID[id]),
  openManagerDialog: noop,
  closeManagerDialog: noop,
  managerOpen: false,
  managerTargetMaterialId: undefined,
});

export function PersonalDocumentProvider({ children }: { children: ReactNode }) {
  const [documents, setDocuments] = useState<PersonalDocumentRecord[]>([]);
  const [managerOpen, setManagerOpen] = useState(false);
  const [managerTargetMaterialId, setManagerTargetMaterialId] = useState<string | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void listPersonalDocuments().then((rows) => {
      if (active) setDocuments(rows);
    });
    const unsubscribe = observePersonalDocuments((rows) => {
      if (active) setDocuments(rows);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const docsByMaterialId = useMemo(() => {
    const map: Record<string, PersonalDocumentRecord> = {};
    for (const doc of documents) {
      if (doc.linkedMaterialId) {
        map[doc.linkedMaterialId] = doc;
      }
    }
    return map;
  }, [documents]);

  const hasAvailableDocument = useCallback(
    (materialId: string | null | undefined) => {
      if (!materialId) return false;
      return Boolean(BUNDLED_DOCUMENTS_BY_ID[materialId] || docsByMaterialId[materialId]);
    },
    [docsByMaterialId],
  );

  const openManagerDialog = useCallback((targetMaterialId?: string) => {
    setManagerTargetMaterialId(targetMaterialId);
    setManagerOpen(true);
  }, []);

  const closeManagerDialog = useCallback(() => {
    setManagerOpen(false);
    setManagerTargetMaterialId(undefined);
  }, []);

  const value = useMemo(
    () => ({
      documents,
      docsByMaterialId,
      bundledByMaterialId: BUNDLED_DOCUMENTS_BY_ID,
      hasAvailableDocument,
      openManagerDialog,
      closeManagerDialog,
      managerOpen,
      managerTargetMaterialId,
    }),
    [
      documents,
      docsByMaterialId,
      hasAvailableDocument,
      openManagerDialog,
      closeManagerDialog,
      managerOpen,
      managerTargetMaterialId,
    ],
  );

  return (
    <PersonalDocumentContext.Provider value={value}>
      {children}
    </PersonalDocumentContext.Provider>
  );
}

export function usePersonalDocuments() {
  return useContext(PersonalDocumentContext);
}
