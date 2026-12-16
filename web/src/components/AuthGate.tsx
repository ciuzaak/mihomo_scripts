import React, { useState } from 'react';
import { motion } from 'motion/react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { authApi, setPanelToken } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface AuthGateProps {
  onAuthenticated: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthenticated }) => {
  const { t } = useI18n();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secret.trim()) return;
    setLoading(true);
    setError('');
    try {
      const res = await authApi.login(secret.trim());
      if (res.token) setPanelToken(res.token);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative">
      <div className="ambient-backdrop" />
      <motion.form
        initial={{ opacity: 0, y: 16, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        onSubmit={handleSubmit}
        className="relative z-10 w-full max-w-sm bento-card p-6 space-y-5"
      >
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="font-display font-bold text-lg text-[var(--text-primary)]">
              Mihomo Studio
            </h1>
            <p className="text-xs text-[var(--text-secondary)]">{t('auth.subtitle')}</p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-[var(--text-secondary)]">{t('auth.label')}</label>
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] focus-within:border-indigo-500/50">
            <KeyRound className="w-4 h-4 text-[var(--text-muted)]" />
            <input
              type="password"
              autoFocus
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={t('auth.placeholder')}
              className="flex-1 bg-transparent text-sm outline-none text-[var(--text-primary)]"
            />
          </div>
          {error && <p className="text-xs text-rose-500">{error}</p>}
        </div>

        <button
          type="submit"
          disabled={loading || !secret.trim()}
          className="w-full py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-600 text-white text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer"
        >
          {loading ? t('auth.verifying') : t('auth.submit')}
        </button>
      </motion.form>
    </div>
  );
};
