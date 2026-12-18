import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  MessageCircle,
  RefreshCw,
  Send,
  Upload,
  X,
} from 'lucide-react';
import {
  CHAT_CONSOLE_CONFIG_URL,
  ChatMessageItem,
  ChatSpaceItem,
  DriveFileItem,
  WorkspaceApiError,
  listChatMessages,
  listChatSpaces,
  listDriveFolderFiles,
  sendChatMessage,
  uploadFileToDriveFolder,
} from '../utils/workspaceBridge';

const DRIVE_FOLDERS = [
  { id: '1Joel5ZB-YlmV2KAMP0k6MGpE1rx7a8AU', label: 'Amiga .MOD & Chiptune Exchanging' },
  { id: '1NZ7yOt5MXlWPeCEAogpoZIKSmjrRtCmi', label: 'MIDI & Other Music Types' },
] as const;

interface CrWorkspacePanelsProps {
  accessToken: string | null;
  onRequireReconnect: () => void;
}

export default function CrWorkspacePanels({
  accessToken,
  onRequireReconnect,
}: CrWorkspacePanelsProps) {
  const [activeTab, setActiveTab] = useState<'drive' | 'chat'>('drive');

  // Drive state
  const [selectedFolderId, setSelectedFolderId] = useState<string>(DRIVE_FOLDERS[0].id);
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [driveSuccess, setDriveSuccess] = useState<string | null>(null);
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Chat state
  const [chatSpaces, setChatSpaces] = useState<ChatSpaceItem[]>([]);
  const [selectedSpace, setSelectedSpace] = useState<string>('');
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatNeedsConfig, setChatNeedsConfig] = useState(false);
  const [chatDraft, setChatDraft] = useState('');
  const [confirmChatSend, setConfirmChatSend] = useState(false);
  const [sendingChat, setSendingChat] = useState(false);
  const [chatSuccess, setChatSuccess] = useState<string | null>(null);

  // Deduplicate rapid effect triggers for identical token+folder/space
  const lastLoadedDriveKeyRef = useRef<string>('');
  const lastLoadedSpacesTokenRef = useRef<string>('');
  const lastLoadedChatKeyRef = useRef<string>('');

  const loadDriveFiles = async (folderId = selectedFolderId, force = false) => {
    if (!accessToken) return;
    const key = `${accessToken}:${folderId}`;
    if (!force && lastLoadedDriveKeyRef.current === key) return;
    lastLoadedDriveKeyRef.current = key;
    setDriveLoading(true);
    setDriveError(null);
    try {
      const files = await listDriveFolderFiles(accessToken, folderId, 20);
      setDriveFiles(files);
    } catch (err: any) {
      lastLoadedDriveKeyRef.current = '';
      if (err instanceof WorkspaceApiError && err.status === 401) {
        onRequireReconnect();
      }
      setDriveError(err?.message || 'Unable to list Google Drive files.');
    } finally {
      setDriveLoading(false);
    }
  };

  const loadChatSpaces = async (force = false) => {
    if (!accessToken) return;
    if (!force && lastLoadedSpacesTokenRef.current === accessToken) return;
    lastLoadedSpacesTokenRef.current = accessToken;
    setChatLoading(true);
    setChatError(null);
    setChatNeedsConfig(false);
    try {
      const spaces = await listChatSpaces(accessToken);
      setChatSpaces(spaces);
      if (spaces.length > 0 && !selectedSpace) {
        setSelectedSpace(spaces[0].name);
      }
    } catch (err: any) {
      lastLoadedSpacesTokenRef.current = '';
      if (err instanceof WorkspaceApiError) {
        if (err.status === 401) onRequireReconnect();
        if (err.needsChatAppConfig) setChatNeedsConfig(true);
      }
      setChatError(err?.message || 'Unable to load Google Chat spaces.');
    } finally {
      setChatLoading(false);
    }
  };

  const loadChatMessages = async (spaceName: string, force = false) => {
    if (!accessToken || !spaceName) return;
    const key = `${accessToken}:${spaceName}`;
    if (!force && lastLoadedChatKeyRef.current === key) return;
    lastLoadedChatKeyRef.current = key;
    setChatLoading(true);
    setChatError(null);
    try {
      const msgs = await listChatMessages(accessToken, spaceName, 25);
      setChatMessages(msgs);
    } catch (err: any) {
      lastLoadedChatKeyRef.current = '';
      if (err instanceof WorkspaceApiError && err.needsChatAppConfig) {
        setChatNeedsConfig(true);
      }
      setChatError(err?.message || 'Unable to load Google Chat messages.');
    } finally {
      setChatLoading(false);
    }
  };

  useEffect(() => {
    if (!accessToken) return;
    if (activeTab === 'drive') {
      void loadDriveFiles(selectedFolderId);
    } else if (activeTab === 'chat' && chatSpaces.length === 0) {
      void loadChatSpaces();
    }
  }, [accessToken, activeTab, selectedFolderId]);

  useEffect(() => {
    if (accessToken && activeTab === 'chat' && selectedSpace) {
      void loadChatMessages(selectedSpace);
    }
  }, [accessToken, activeTab, selectedSpace]);

  const handleConfirmDriveUpload = async () => {
    if (!accessToken || !pendingUploadFile) return;
    setUploading(true);
    setDriveError(null);
    setDriveSuccess(null);
    try {
      const uploaded = await uploadFileToDriveFolder(accessToken, selectedFolderId, pendingUploadFile);
      setDriveSuccess(`Uploaded "${uploaded.name}" to Google Drive.`);
      setPendingUploadFile(null);
      setTimeout(() => setDriveSuccess(null), 4000);
      await loadDriveFiles(selectedFolderId, true);
    } catch (err: any) {
      setPendingUploadFile(null);
      setDriveError(err?.message || 'Drive upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmChatSend = async () => {
    if (!accessToken || !selectedSpace || !chatDraft.trim()) return;
    setSendingChat(true);
    setChatError(null);
    setChatSuccess(null);
    try {
      await sendChatMessage(accessToken, selectedSpace, chatDraft);
      setConfirmChatSend(false);
      setChatDraft('');
      setChatSuccess('Message sent to Google Chat space.');
      setTimeout(() => setChatSuccess(null), 4000);
      await loadChatMessages(selectedSpace, true);
    } catch (err: any) {
      setConfirmChatSend(false);
      if (err instanceof WorkspaceApiError && err.needsChatAppConfig) {
        setChatNeedsConfig(true);
      }
      setChatError(err?.message || 'Failed to send Google Chat message.');
    } finally {
      setSendingChat(false);
    }
  };

  if (!accessToken) {
    return null;
  }

  const activeFolderLabel = DRIVE_FOLDERS.find((f) => f.id === selectedFolderId)?.label || 'Folder';
  const activeSpaceObj = chatSpaces.find((s) => s.name === selectedSpace);

  return (
    <section className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('drive')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'drive'
                ? 'bg-cyan-600 border-cyan-500 text-white'
                : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:text-white'
            }`}
          >
            <FolderOpen size={14} />
            <span>Google Drive Browser</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition inline-flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'chat'
                ? 'bg-emerald-600 border-emerald-500 text-white'
                : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:text-white'
            }`}
          >
            <MessageCircle size={14} />
            <span>Google Chat Spaces</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            if (activeTab === 'drive') void loadDriveFiles(selectedFolderId, true);
            else if (selectedSpace) void loadChatMessages(selectedSpace, true);
            else void loadChatSpaces(true);
          }}
          disabled={driveLoading || chatLoading}
          className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw size={12} className={driveLoading || chatLoading ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {/* DRIVE PANEL */}
      {activeTab === 'drive' && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {DRIVE_FOLDERS.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setSelectedFolderId(folder.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer transition ${
                    selectedFolderId === folder.id
                      ? 'bg-zinc-800 border-cyan-500/60 text-cyan-200 font-semibold'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {folder.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/50 text-cyan-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload size={13} />
              <span>Upload to Folder</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) setPendingUploadFile(f);
              }}
            />
          </div>

          {driveError && (
            <div className="px-3 py-2 rounded-lg bg-red-950/60 border border-red-800/60 text-xs text-red-200 flex items-center gap-2">
              <AlertCircle size={14} className="shrink-0" />
              <span className="break-words">{driveError}</span>
            </div>
          )}

          {driveSuccess && (
            <div className="px-3 py-2 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{driveSuccess}</span>
            </div>
          )}

          {driveLoading ? (
            <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg p-6 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <RefreshCw size={14} className="animate-spin text-cyan-400" />
              <span>Loading Drive folder...</span>
            </div>
          ) : driveFiles.length === 0 ? (
            <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg p-6 text-center text-xs text-zinc-400">
              No files found in this folder yet. Upload a tracker module or MIDI file to share it.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-[260px] overflow-y-auto pr-1">
              {driveFiles.map((file) => (
                <a
                  key={file.id}
                  href={file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-zinc-950/80 hover:bg-zinc-900 border border-zinc-800 hover:border-cyan-500/40 rounded-lg p-2.5 flex items-center justify-between gap-2 transition"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100 truncate">{file.name}</div>
                    <div className="text-[10px] text-zinc-500 tabular-nums">
                      {file.size ? `${Math.max(1, Math.round(Number(file.size) / 1024))} KB` : 'File'}
                    </div>
                  </div>
                  <ExternalLink size={12} className="text-zinc-500 shrink-0" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* CHAT PANEL */}
      {activeTab === 'chat' && (
        <div className="flex flex-col gap-3">
          {chatError && (
            <div className="px-3 py-2.5 rounded-lg bg-amber-950/50 border border-amber-700/60 text-xs text-amber-200 flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-400" />
                <span className="break-words">{chatError}</span>
              </div>
              {chatNeedsConfig && (
                <a
                  href={CHAT_CONSOLE_CONFIG_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="self-start px-3 py-1 rounded bg-zinc-950 border border-amber-600/60 text-amber-200 hover:text-white inline-flex items-center gap-1.5 text-[11px] font-semibold"
                >
                  <span>Configure Google Chat App in Cloud Console</span>
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
          )}

          {chatSuccess && (
            <div className="px-3 py-2 rounded-lg bg-emerald-950/50 border border-emerald-700/60 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 size={14} className="shrink-0" />
              <span>{chatSuccess}</span>
            </div>
          )}

          {chatSpaces.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {chatSpaces.map((sp) => (
                <button
                  key={sp.name}
                  type="button"
                  onClick={() => setSelectedSpace(sp.name)}
                  className={`px-3 py-1 rounded-lg text-xs border cursor-pointer transition ${
                    selectedSpace === sp.name
                      ? 'bg-emerald-950/60 border-emerald-500/60 text-emerald-200 font-semibold'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {sp.displayName || sp.name}
                </button>
              ))}
            </div>
          )}

          {chatLoading ? (
            <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg p-6 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <RefreshCw size={14} className="animate-spin text-emerald-400" />
              <span>Loading Google Chat...</span>
            </div>
          ) : chatSpaces.length === 0 && !chatError ? (
            <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg p-6 text-center text-xs text-zinc-400">
              No Google Chat spaces found for this account. Note: Google Chat API requires a Business or Enterprise Google Workspace account.
            </div>
          ) : selectedSpace ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 max-h-[240px] overflow-y-auto pr-1">
                {chatMessages.length === 0 ? (
                  <div className="text-xs text-zinc-500 text-center py-4">
                    No messages in this space yet.
                  </div>
                ) : (
                  chatMessages.map((msg) => (
                    <div
                      key={msg.name}
                      className="bg-zinc-950/80 border border-zinc-800 rounded-lg p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-1">
                        <span className="font-semibold text-emerald-300">
                          {msg.sender?.displayName || msg.sender?.type || 'Member'}
                        </span>
                        <span className="tabular-nums">{msg.createTime?.slice(0, 16).replace('T', ' ') || ''}</span>
                      </div>
                      <p className="whitespace-pre-wrap break-words font-sans text-zinc-200">
                        {msg.text || '(No text content)'}
                      </p>
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!chatDraft.trim()) return;
                  setConfirmChatSend(true);
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={chatDraft}
                  onChange={(e) => setChatDraft(e.target.value)}
                  placeholder={`Message ${activeSpaceObj?.displayName || 'space'}...`}
                  className="flex-1 bg-zinc-950 border border-zinc-800 focus:border-emerald-500 rounded-lg px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none font-sans"
                />
                <button
                  type="submit"
                  disabled={!chatDraft.trim() || sendingChat}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Send size={12} />
                  <span>Send</span>
                </button>
              </form>
            </div>
          ) : null}
        </div>
      )}

      {/* Mandatory Confirmation Modal: Drive Upload */}
      {pendingUploadFile && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-zinc-900 border border-zinc-700 rounded-xl p-5 flex flex-col gap-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-bold text-zinc-100">Confirm Google Drive Upload</h3>
              <button type="button" onClick={() => setPendingUploadFile(null)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-zinc-300 font-sans">
              Upload <strong className="text-cyan-300">{pendingUploadFile.name}</strong> ({Math.max(1, Math.round(pendingUploadFile.size / 1024))} KB) to <strong className="text-white">{activeFolderLabel}</strong>?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingUploadFile(null)}
                disabled={uploading}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDriveUpload()}
                disabled={uploading}
                className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {uploading ? <RefreshCw size={13} className="animate-spin" /> : <Upload size={13} />}
                <span>{uploading ? 'Uploading...' : 'Confirm Upload'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mandatory Confirmation Modal: Google Chat Send */}
      {confirmChatSend && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md bg-zinc-900 border border-zinc-700 rounded-xl p-5 flex flex-col gap-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-bold text-zinc-100">Confirm Google Chat Message</h3>
              <button type="button" onClick={() => setConfirmChatSend(false)} className="text-zinc-400 hover:text-white cursor-pointer">
                <X size={16} />
              </button>
            </div>
            <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 text-xs text-zinc-200 font-sans">
              <div className="text-zinc-400 mb-1">
                Space: <strong className="text-emerald-300">{activeSpaceObj?.displayName || selectedSpace}</strong>
              </div>
              <div className="whitespace-pre-wrap">{chatDraft}</div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmChatSend(false)}
                disabled={sendingChat}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmChatSend()}
                disabled={sendingChat}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {sendingChat ? <RefreshCw size={13} className="animate-spin" /> : <Send size={13} />}
                <span>{sendingChat ? 'Sending...' : 'Confirm & Send'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
