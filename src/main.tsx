import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './styles.css';
import { getSupabaseClient } from './lib/supabase.ts';

// Process email confirmation callbacks even when they return to the home screen.
getSupabaseClient();

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
