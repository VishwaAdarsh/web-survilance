import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { formatDuration } from '../lib/sessionEngine';
import type { AuditAction, AuditLogEntry } from '../types/monitor';

interface AuditLogViewProps {
  logs: AuditLogEntry[];
}

export function AuditLogView({ logs }: AuditLogViewProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [actionFilter, setActionFilter] = useState<'all' | AuditAction>('all');

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return logs.filter((entry) => {
      const matchesAction = actionFilter === 'all' ? true : entry.action === actionFilter;
      const matchesQuery =
        !q ||
        entry.actorName.toLowerCase().includes(q) ||
        entry.deviceId.toLowerCase().includes(q) ||
        entry.sessionId.toLowerCase().includes(q) ||
        entry.details.toLowerCase().includes(q);
      return matchesAction && matchesQuery;
    });
  }, [logs, searchTerm, actionFilter]);

  const handleExportCsv = () => {
    const header = ['Timestamp', 'Session ID', 'Action', 'Actor', 'Device ID', 'Duration (s)', 'Details'];
    const rows = filtered.map((l) => [
      l.createdAt,
      l.sessionId,
      l.action,
      l.actorName,
      l.deviceId,
      String(l.durationSec),
      `"${l.details.replace(/"/g, '""')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `screenwatch-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Compliance Audit Trail</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Immutable log of session starts, explicit opt-in consent, pauses, stops, and exports
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="Filter audit logs"
              placeholder="Filter actor, device, or session..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600 w-56"
            />
          </div>
          <select
            aria-label="Filter by action type"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value as 'all' | AuditAction)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-sky-600"
          >
            <option value="all">All Actions</option>
            <option value="session_created">session_created</option>
            <option value="consent_granted">consent_granted</option>
            <option value="consent_declined">consent_declined</option>
            <option value="session_paused">session_paused</option>
            <option value="session_resumed">session_resumed</option>
            <option value="session_stopped">session_stopped</option>
            <option value="auto_stopped">auto_stopped</option>
            <option value="playback_viewed">playback_viewed</option>
            <option value="log_exported">log_exported</option>
            <option value="policy_updated">policy_updated</option>
          </select>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Actor</th>
                <th className="py-3 px-4">Device / Target</th>
                <th className="py-3 px-4 text-right">Session Offset</th>
                <th className="py-3 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                    No audit entries match your current filters.
                  </td>
                </tr>
              ) : (
                filtered.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {entry.createdAt.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                      {entry.action}
                    </td>
                    <td className="py-2.5 px-4 text-slate-800 whitespace-nowrap">
                      {entry.actorName}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {entry.deviceId}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700 text-right whitespace-nowrap">
                      {formatDuration(entry.durationSec)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 max-w-md truncate">
                      {entry.details}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
