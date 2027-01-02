import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FiFileText, FiLayers, FiPlus } from "react-icons/fi";
import PageHeader from "../../components/Shared/PageHeader";
import StatusAlert from "../../components/Shared/StatusAlert";
import ReadOnlyNotice from "../../components/Shared/ReadOnlyNotice";
import useCurrentUser from "../../utils/useCurrentUser";
import DocumentTemplates from "../../components/System/documentComponents/DocumentTemplates";
import Document_Library from "../../components/System/documentComponents/DocumentLibrary";
import DocumentAddTemplate from "../../components/System/documentComponents/DocumentAddTemplate";
import AddDocument from "../../components/System/documentComponents/AddDocument";
import EditDocument from "../../components/System/documentComponents/EditDocument";
import EditDocumentTemplate from "../../components/System/documentComponents/EditDocumentTemplate";
import { useFetch } from "../../utils/useFetch";
import { hasPermission, PERMISSIONS } from "../../config/permissions";

const Document = () => {
  const { data: currentUserData } = useCurrentUser();
  const user = currentUserData?.user;
  const canViewTemplates = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENT_TEMPLATES_VIEW);
  const canCreateDocument = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENTS_CREATE);
  const canEditDocument = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENTS_EDIT);
  const canDeleteDocument = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENTS_DELETE);
  const canCreateTemplate = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENT_TEMPLATES_CREATE);
  const canEditTemplate = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENT_TEMPLATES_EDIT);
  const canDeleteTemplate = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENT_TEMPLATES_DELETE);
  const canMutate = canCreateDocument || canEditDocument || canDeleteDocument || canCreateTemplate || canEditTemplate || canDeleteTemplate;
  const [showAddTemplateModal, setShowAddTemplateModal] = useState(false);
  const [showAddDocumentModal, setShowAddDocumentModal] = useState(false);
  const [selectedDocument, setSelectedDocument] = useState(null);
  const [selectedTemplate, setSelectedTemplate] = useState(null);
  const [alert, setAlert] = useState(null);

  const {
    data: documentsData,
    isLoading: isDocumentsLoading,
    isFetching: isDocumentsFetching,
    isError: isDocumentsError,
    error: documentsError,
  } = useQuery({
    queryKey: ["documents"],
    queryFn: () => useFetch("/documents/getDocuments"),
  });

  const {
    data: templateData,
    isLoading: isTemplatesLoading,
    isFetching: isTemplatesFetching,
    isError: isTemplatesError,
    error: templatesError,
  } = useQuery({
    queryKey: ["templates"],
    queryFn: () => useFetch("/documents/getTemplates"),
    enabled: canViewTemplates,
  });

  const documents = documentsData?.documents || [];
  const templates = canViewTemplates ? templateData?.templates || [] : [];
  const templateDocuments = canViewTemplates ? templateData?.template_documents || [] : [];
  const showTemplateError = canViewTemplates && isTemplatesError && templatesError?.status !== 403;

  const isInitialLoading = isDocumentsLoading || isTemplatesLoading;
  const isRefreshing = !isInitialLoading && (isDocumentsFetching || (canViewTemplates && isTemplatesFetching));
  const loadError = documentsError?.message || (showTemplateError && templatesError?.message) || "Failed to load document records.";

  const libraryDocumentsCount = documents.length;
  const activeDocumentsCount = documents.filter((document) => document.document_status === "active").length;
  const templatesCount = templates.length;
  const activeTemplatesCount = templates.filter((template) => template.template_status === "active").length;

  const handleSaved = (message) => {
    setAlert({ type: "success", message });
  };

  return (
    <main className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
        <PageHeader
          title="Document Library"
          description="Manage reusable documents and template checklists for projects and listings"
          icon={FiFileText}
        />

        {canCreateTemplate || canCreateDocument ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {canCreateTemplate ? <button type="button" onClick={() => setShowAddTemplateModal(true)} disabled={isInitialLoading} className="inline-flex items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 shadow-sm transition hover:bg-gray-900 hover:text-white disabled:opacity-60"><FiLayers className="h-4 w-4" />Add Template</button> : null}
            {canCreateDocument ? <button type="button" onClick={() => setShowAddDocumentModal(true)} disabled={isInitialLoading} className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-600 bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:bg-blue-300"><FiPlus className="h-4 w-4" />Add Document</button> : null}
          </div>
        ) : null}
      </div>

      {!canMutate ? <ReadOnlyNotice message="This account has view-only document access." /> : null}
      {alert ? <StatusAlert type={alert.type} message={alert.message} onClose={() => setAlert(null)} /> : null}
      {isInitialLoading ? <StatusAlert type="loading" message="Loading document records..." /> : null}
      {isRefreshing ? <StatusAlert type="info" message="Refreshing document records..." /> : null}
      {isDocumentsError || showTemplateError ? <StatusAlert type="error" message={loadError} /> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex min-h-[130px] flex-col justify-between rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:shadow-md">
          <h4 className="text-sm font-semibold text-gray-500">Library Documents</h4>
          <p className="text-3xl font-bold text-gray-900">{libraryDocumentsCount}</p>
        </div>
        <div className="flex min-h-[130px] flex-col justify-between rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:shadow-md">
          <h4 className="text-sm font-semibold text-gray-500">Active Documents</h4>
          <p className="text-3xl font-bold text-gray-900">{activeDocumentsCount}</p>
        </div>
        {canViewTemplates ? <><div className="flex min-h-[130px] flex-col justify-between rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:shadow-md">
          <h4 className="text-sm font-semibold text-gray-500">Templates</h4>
          <p className="text-3xl font-bold text-gray-900">{templatesCount}</p>
        </div>
        <div className="flex min-h-[130px] flex-col justify-between rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:shadow-md">
          <h4 className="text-sm font-semibold text-gray-500">Active Templates</h4>
          <p className="text-3xl font-bold text-gray-900">{activeTemplatesCount}</p>
        </div></> : null}
      </div>

      {canViewTemplates ? <DocumentTemplates templates={templates} templateDocuments={templateDocuments} onEditTemplate={setSelectedTemplate} canEdit={canEditTemplate} canDelete={canDeleteTemplate} /> : null}
      <Document_Library documents={documents} onEditDocument={setSelectedDocument} canEdit={canEditDocument} canDelete={canDeleteDocument} />

      {showAddTemplateModal && canCreateTemplate ? (
        <DocumentAddTemplate documents={documents} setShowAddTemplateModal={setShowAddTemplateModal} onSaved={handleSaved} />
      ) : null}
      {showAddDocumentModal && canCreateDocument ? <AddDocument setShowAddDocumentModal={setShowAddDocumentModal} onSaved={handleSaved} /> : null}
      {selectedDocument && canEditDocument ? <EditDocument document={selectedDocument} onClose={() => setSelectedDocument(null)} onSaved={handleSaved} /> : null}
      {selectedTemplate && canViewTemplates && canEditTemplate ? (
        <EditDocumentTemplate
          template={selectedTemplate}
          documents={documents}
          templateDocuments={templateDocuments}
          onClose={() => setSelectedTemplate(null)}
          onSaved={handleSaved}
        />
      ) : null}
    </main>
  );
};

export default Document;



