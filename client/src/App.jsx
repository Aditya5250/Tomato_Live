import React, { useState, useEffect, useRef } from 'react';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';

export default function App() {
  const [orderId, setOrderId] = useState('');
  const [token, setToken] = useState('');
  const [events, setEvents] = useState([]);
  const [latest, setLatest] = useState(null);
  const [question, setQuestion] = useState('Where is my order and why is it late?');
  const [aiReply, setAiReply] = useState(null);
  const esRef = useRef(null);

  const startTracking = () => {
    if (esRef.current) esRef.current.close();
    setEvents([]);
    const url = `${API_BASE}/api/orders/${orderId}/track?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    esRef.current = es;

    const handle = (e) => {
      try {
        const data = JSON.parse(e.data);
        setLatest(data);
        setEvents((prev) => [data, ...prev].slice(0, 20));
      } catch {}
    };

    ['snapshot', 'status_update', 'rider_assigned', 'location_update', 'done'].forEach((t) =>
      es.addEventListener(t, handle)
    );
  };

  useEffect(() => () => esRef.current?.close(), []);

  const askSupport = async () => {
    const res = await fetch(`${API_BASE}/api/support/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ orderId, question }),
    });
    setAiReply(await res.json());
  };

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 760, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>Tomato Live — Order Tracker</h1>
      <div style={{ display: 'grid', gap: 8, marginBottom: 16 }}>
        <input placeholder="Order ID" value={orderId} onChange={(e) => setOrderId(e.target.value)} />
        <input placeholder="Customer/Admin JWT" value={token} onChange={(e) => setToken(e.target.value)} />
        <button onClick={startTracking} disabled={!orderId || !token}>Connect Live SSE Stream</button>
      </div>

      {latest && (
        <div style={{ padding: 12, border: '1px solid #ddd', borderRadius: 8, marginBottom: 16 }}>
          <strong>Status:</strong> {latest.status} |{' '}
          <strong>ETA:</strong> {latest.etaMinutes ? `${latest.etaMinutes} min` : 'Pending'} |{' '}
          <strong>Rider:</strong> {latest.riderId || 'Unassigned'}
        </div>
      )}

      <div style={{ display: 'grid', gap: 8, marginBottom: 16 }}>
        <input value={question} onChange={(e) => setQuestion(e.target.value)} />
        <button onClick={askSupport} disabled={!orderId || !token}>Ask AI Support</button>
        {aiReply && (
          <pre style={{ background: '#f6f8fa', padding: 12, borderRadius: 8, whiteSpace: 'pre-wrap' }}>
            {JSON.stringify(aiReply, null, 2)}
          </pre>
        )}
      </div>

      <h3>Live Events</h3>
      <ul>
        {events.map((ev, i) => (
          <li key={i}>
            <code>{ev.type}</code> — {ev.status} {ev.location ? `(${ev.location.lat.toFixed(4)}, ${ev.location.lng.toFixed(4)})` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
