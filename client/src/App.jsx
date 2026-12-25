import React, { useEffect, useRef, useState } from 'react';
import { API_BASE, apiRequest, signAndSendPaymentWebhook } from './api.js';

const STEPS = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem('tomato_token') || '');
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem('tomato_user');
    return saved ? JSON.parse(saved) : null;
  });
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'customer',
    lat: 12.9716,
    lng: 77.5946,
    capacity: 2,
  });

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Data state
  const [restaurants, setRestaurants] = useState([]);
  const [orders, setOrders] = useState([]);
  const [selectedOrder, setSelectedOrder] = useState(null);

  // Place order form
  const [orderForm, setOrderForm] = useState({
    restaurantId: '',
    itemName: 'Margherita Pizza',
    quantity: 1,
    price: 14.99,
    lat: 12.9352,
    lng: 77.6245,
    notes: '',
  });

  // Live SSE tracking state
  const [liveState, setLiveState] = useState(null);
  const [liveEvents, setLiveEvents] = useState([]);
  const [sseConnected, setSseConnected] = useState(false);
  const esRef = useRef(null);

  // AI Support state
  const [question, setQuestion] = useState('Where is my order and why is it late?');
  const [supportReply, setSupportReply] = useState(null);

  // Rider state
  const [riderCoords, setRiderCoords] = useState({ lat: 12.9716, lng: 77.5946 });
  const [riderOffers, setRiderOffers] = useState([]);

  const saveSession = (nextToken, nextUser) => {
    setToken(nextToken);
    setUser(nextUser);
    localStorage.setItem('tomato_token', nextToken);
    localStorage.setItem('tomato_user', JSON.stringify(nextUser));
  };

  const logout = () => {
    esRef.current?.close();
    setToken('');
    setUser(null);
    setOrders([]);
    setSelectedOrder(null);
    setLiveState(null);
    setLiveEvents([]);
    localStorage.removeItem('tomato_token');
    localStorage.removeItem('tomato_user');
  };

  const loadRestaurants = async () => {
    try {
      const data = await apiRequest('/api/auth/restaurants');
      setRestaurants(data.restaurants || []);
      if (data.restaurants?.length && !orderForm.restaurantId) {
        setOrderForm((f) => ({ ...f, restaurantId: data.restaurants[0].id }));
      }
    } catch {
      // ignore
    }
  };

  const loadOrders = async (activeToken = token) => {
    if (!activeToken) return;
    try {
      const data = await apiRequest('/api/orders', { token: activeToken });
      const list = data.orders || [];
      setOrders(list);
      if (selectedOrder) {
        const refreshed = list.find((o) => o.id === selectedOrder.id);
        if (refreshed) setSelectedOrder(refreshed);
      } else if (list.length > 0) {
        setSelectedOrder(list[0]);
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const loadRiderOffers = async (activeToken = token, activeUser = user) => {
    if (!activeToken || activeUser?.role !== 'rider') return;
    try {
      const data = await apiRequest(`/api/riders/${activeUser.id}/offers`, {
        token: activeToken,
      });
      setRiderOffers(data.offers || []);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    loadRestaurants();
    if (token && user) {
      loadOrders();
      if (user.role === 'rider') loadRiderOffers();
    }
    return () => esRef.current?.close();
  }, [token]);

  // Connect SSE whenever selectedOrder changes
  useEffect(() => {
    esRef.current?.close();
    setSseConnected(false);
    setLiveEvents([]);
    setLiveState(null);
    setSupportReply(null);

    if (!selectedOrder || !token) return;

    const url = `${API_BASE}/api/orders/${selectedOrder.id}/track?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    esRef.current = es;

    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);

    const onEvent = (e) => {
      try {
        const payload = JSON.parse(e.data);
        setLiveState(payload);
        setLiveEvents((prev) => [payload, ...prev].slice(0, 25));
        if (payload.status) {
          setSelectedOrder((prev) => (prev ? { ...prev, status: payload.status, riderId: payload.riderId ?? prev.riderId } : prev));
          setOrders((prev) =>
            prev.map((o) => (o.id === selectedOrder.id ? { ...o, status: payload.status } : o))
          );
        }
      } catch {
        // ignore
      }
    };

    ['snapshot', 'status_update', 'rider_assigned', 'location_update', 'done'].forEach((evt) =>
      es.addEventListener(evt, onEvent)
    );

    return () => es.close();
  }, [selectedOrder?.id, token]);

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const path = authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        authMode === 'login'
          ? { email: authForm.email, password: authForm.password }
          : {
              name: authForm.name,
              email: authForm.email,
              password: authForm.password,
              role: authForm.role,
              capacity: authForm.role === 'rider' ? Number(authForm.capacity) : undefined,
              location: { lat: Number(authForm.lat), lng: Number(authForm.lng) },
            };

      const data = await apiRequest(path, { method: 'POST', body });
      saveSession(data.token, data.user);
      setNotice(`Signed in as ${data.user.name} (${data.user.role})`);
      await loadRestaurants();
      await loadOrders(data.token);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceOrder = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const idempotencyKey = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const created = await apiRequest('/api/orders', {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          restaurantId: orderForm.restaurantId,
          items: [
            {
              name: orderForm.itemName,
              quantity: Number(orderForm.quantity),
              price: Number(orderForm.price),
            },
          ],
          deliveryLocation: {
            lat: Number(orderForm.lat),
            lng: Number(orderForm.lng),
          },
          notes: orderForm.notes,
        },
      });
      setNotice(`Order ${created.id} placed! Now complete payment to accept it.`);
      setSelectedOrder(created);
      await loadOrders();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handlePayOrder = async (order) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await signAndSendPaymentWebhook({ orderId: order.id, amount: order.total });
      setNotice(`Signed payment webhook succeeded for order ${order.id}! Status -> ACCEPTED.`);
      await loadOrders();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (orderId, status) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await apiRequest(`/api/orders/${orderId}/status`, {
        method: 'POST',
        token,
        body: { status },
      });
      setNotice(`Order ${orderId} updated to ${status}`);
      await loadOrders();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleAskSupport = async (e) => {
    e.preventDefault();
    if (!selectedOrder) return;
    setError('');
    setBusy(true);
    try {
      const data = await apiRequest('/api/support/ask', {
        method: 'POST',
        token,
        body: { orderId: selectedOrder.id, question },
      });
      setSupportReply(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRiderPing = async () => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await apiRequest(`/api/riders/${user.id}/location`, {
        method: 'POST',
        token,
        body: { lat: Number(riderCoords.lat), lng: Number(riderCoords.lng), speedKmh: 28 },
      });
      setNotice('Location ping sent! Rider is online for 60s.');
      await loadRiderOffers();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptOffer = async (offerId) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest(`/api/riders/${user.id}/offers/${offerId}/accept`, {
        method: 'POST',
        token,
      });
      setNotice(`Accepted offer ${offerId} for order ${res.order_id}!`);
      await loadRiderOffers();
      await loadOrders();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const currentStatus = liveState?.status || selectedOrder?.status;
  const currentStepIdx = STEPS.indexOf(currentStatus);

  return (
    <div className="container">
      <header className="topbar">
        <div className="brand">
          <h1>Tomato Live</h1>
          <span className="badge">MERN + Redis Dispatch</span>
        </div>
        {user ? (
          <div className="row">
            <span className="badge">
              {user.name} ({user.role})
            </span>
            <button className="secondary" onClick={logout}>
              Logout
            </button>
          </div>
        ) : (
          <a href={`${API_BASE}/docs`} target="_blank" rel="noreferrer">
            API Docs (/docs)
          </a>
        )}
      </header>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert info">{notice}</div>}

      {!user ? (
        <div className="card" style={{ maxWidth: 460, margin: '24px auto' }}>
          <div className="tabs">
            <button
              type="button"
              className={authMode === 'login' ? 'active' : 'secondary'}
              onClick={() => setAuthMode('login')}
            >
              Login
            </button>
            <button
              type="button"
              className={authMode === 'register' ? 'active' : 'secondary'}
              onClick={() => setAuthMode('register')}
            >
              Register
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="form-grid">
            {authMode === 'register' && (
              <>
                <div>
                  <label>Full Name</label>
                  <input
                    required
                    value={authForm.name}
                    onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                    placeholder="Aditya Raj"
                  />
                </div>
                <div>
                  <label>Role</label>
                  <select
                    value={authForm.role}
                    onChange={(e) => setAuthForm({ ...authForm, role: e.target.value })}
                  >
                    <option value="customer">Customer</option>
                    <option value="restaurant">Restaurant</option>
                    <option value="rider">Rider</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
              </>
            )}

            <div>
              <label>Email</label>
              <input
                type="email"
                required
                value={authForm.email}
                onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                placeholder="you@example.com"
              />
            </div>

            <div>
              <label>Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                placeholder="Min 6 characters"
              />
            </div>

            {authMode === 'register' && (authForm.role === 'restaurant' || authForm.role === 'rider') && (
              <div className="row">
                <div style={{ flex: 1 }}>
                  <label>Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={authForm.lat}
                    onChange={(e) => setAuthForm({ ...authForm, lat: e.target.value })}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label>Longitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={authForm.lng}
                    onChange={(e) => setAuthForm({ ...authForm, lng: e.target.value })}
                  />
                </div>
              </div>
            )}

            <button type="submit" disabled={busy}>
              {busy ? 'Please wait...' : authMode === 'login' ? 'Login' : 'Create Account'}
            </button>
          </form>
        </div>
      ) : (
        <div className="grid">
          {/* Left Column: Role Action Panel */}
          <div className="form-grid">
            {(user.role === 'customer' || user.role === 'admin') && (
              <div className="card">
                <h2>Place New Order</h2>
                <form onSubmit={handlePlaceOrder} className="form-grid">
                  <div>
                    <label>Restaurant</label>
                    <select
                      required
                      value={orderForm.restaurantId}
                      onChange={(e) => setOrderForm({ ...orderForm, restaurantId: e.target.value })}
                    >
                      <option value="">-- Select Restaurant --</option>
                      {restaurants.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    {restaurants.length === 0 && (
                      <small style={{ color: '#64748b' }}>
                        No restaurants yet — register one in another tab or via /docs.
                      </small>
                    )}
                  </div>
                  <div className="row">
                    <div style={{ flex: 2 }}>
                      <label>Item Name</label>
                      <input
                        required
                        value={orderForm.itemName}
                        onChange={(e) => setOrderForm({ ...orderForm, itemName: e.target.value })}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label>Qty</label>
                      <input
                        type="number"
                        min="1"
                        value={orderForm.quantity}
                        onChange={(e) => setOrderForm({ ...orderForm, quantity: e.target.value })}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label>Price ($)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={orderForm.price}
                        onChange={(e) => setOrderForm({ ...orderForm, price: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="row">
                    <div style={{ flex: 1 }}>
                      <label>Delivery Lat</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={orderForm.lat}
                        onChange={(e) => setOrderForm({ ...orderForm, lat: e.target.value })}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label>Delivery Lng</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={orderForm.lng}
                        onChange={(e) => setOrderForm({ ...orderForm, lng: e.target.value })}
                      />
                    </div>
                  </div>
                  <button type="submit" disabled={busy || !orderForm.restaurantId}>
                    Place Order (${(orderForm.quantity * orderForm.price).toFixed(2)})
                  </button>
                </form>
              </div>
            )}

            {user.role === 'rider' && (
              <div className="card">
                <h2>Rider Console</h2>
                <div className="form-grid">
                  <div className="row">
                    <div style={{ flex: 1 }}>
                      <label>Lat</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={riderCoords.lat}
                        onChange={(e) => setRiderCoords({ ...riderCoords, lat: e.target.value })}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label>Lng</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={riderCoords.lng}
                        onChange={(e) => setRiderCoords({ ...riderCoords, lng: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="row">
                    <button onClick={handleRiderPing} disabled={busy}>
                      Send GPS Ping
                    </button>
                    <button className="secondary" onClick={() => loadRiderOffers()}>
                      Refresh Offers
                    </button>
                  </div>
                  <div>
                    <strong>Active Offers ({riderOffers.length})</strong>
                    {riderOffers.map((off) => (
                      <div key={off.offer_id} className="order-item row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
                        <span>Order: {off.order_id.slice(-6)}</span>
                        <button className="success" onClick={() => handleAcceptOffer(off.offer_id)}>
                          Accept Offer
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <h2 style={{ margin: 0 }}>Your Orders ({orders.length})</h2>
                <button className="secondary" onClick={() => loadOrders()}>
                  Refresh
                </button>
              </div>
              {orders.length === 0 && <p style={{ color: '#64748b' }}>No orders yet.</p>}
              {orders.map((o) => (
                <div
                  key={o.id}
                  className={`order-item ${selectedOrder?.id === o.id ? 'selected' : ''}`}
                  onClick={() => setSelectedOrder(o)}
                >
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>#{o.id.slice(-6)}</strong>
                    <span className={`badge status-${o.status}`}>{o.status}</span>
                  </div>
                  <div className="row" style={{ justifyContent: 'space-between', marginTop: 6, fontSize: '0.85rem', color: '#475569' }}>
                    <span>Total: ${o.total}</span>
                    <span>Payment: {o.paymentStatus}</span>
                  </div>
                  <div className="row" style={{ marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
                    {o.status === 'PLACED' && o.paymentStatus !== 'PAID' && (
                      <button className="success" onClick={() => handlePayOrder(o)} disabled={busy}>
                        Pay Now (Signed Webhook)
                      </button>
                    )}
                    {o.status === 'ACCEPTED' && (user.role === 'restaurant' || user.role === 'admin') && (
                      <button onClick={() => handleStatusChange(o.id, 'READY')} disabled={busy}>
                        Mark READY (Dispatch)
                      </button>
                    )}
                    {o.status === 'READY' && (user.role === 'rider' || user.role === 'admin') && (
                      <button onClick={() => handleStatusChange(o.id, 'PICKED_UP')} disabled={busy}>
                        Mark PICKED_UP
                      </button>
                    )}
                    {o.status === 'PICKED_UP' && (user.role === 'rider' || user.role === 'admin') && (
                      <button className="success" onClick={() => handleStatusChange(o.id, 'DELIVERED')} disabled={busy}>
                        Mark DELIVERED
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Column: Live Tracking & AI Support */}
          <div className="form-grid">
            <div className="card">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2 style={{ margin: 0 }}>Live Order Tracking</h2>
                <span className="badge">{sseConnected ? 'SSE Live' : 'Idle'}</span>
              </div>

              {!selectedOrder ? (
                <p style={{ color: '#64748b' }}>Select or place an order to track it in real time.</p>
              ) : (
                <>
                  <div className="stepper">
                    {STEPS.map((st, idx) => (
                      <div
                        key={st}
                        className={`step ${
                          idx < currentStepIdx ? 'done' : idx === currentStepIdx ? 'current' : ''
                        }`}
                      >
                        {st}
                      </div>
                    ))}
                  </div>

                  <div style={{ fontSize: '0.9rem', marginBottom: 12 }}>
                    <div><strong>Order ID:</strong> <code>{selectedOrder.id}</code></div>
                    <div><strong>Rider:</strong> {liveState?.riderId || selectedOrder.riderId || 'Awaiting assignment'}</div>
                    <div>
                      <strong>ETA:</strong>{' '}
                      {liveState?.etaMinutes
                        ? `${liveState.etaMinutes} min (${liveState.distanceKm} km away)`
                        : 'Pending rider ping'}
                    </div>
                    {liveState?.location && (
                      <div>
                        <strong>Rider GPS:</strong> {liveState.location.lat.toFixed(5)}, {liveState.location.lng.toFixed(5)}
                      </div>
                    )}
                  </div>

                  <h3>Live SSE Events</h3>
                  <div className="log-box">
                    {liveEvents.length === 0
                      ? 'Waiting for events...'
                      : liveEvents.map((ev, i) => (
                          <div key={i}>
                            [{ev.timestamp?.slice(11, 19) || 'now'}] {ev.type} → {ev.status}
                            {ev.etaMinutes ? ` (ETA ${ev.etaMinutes}m)` : ''}
                          </div>
                        ))}
                  </div>
                </>
              )}
            </div>

            <div className="card">
              <h2>AI Order Support</h2>
              <form onSubmit={handleAskSupport} className="form-grid">
                <div className="row">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setQuestion('Where is my order?')}
                  >
                    Where is my order?
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setQuestion('Why is it late?')}
                  >
                    Why is it late?
                  </button>
                </div>
                <input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Ask about your selected order..."
                />
                <button type="submit" disabled={!selectedOrder || busy}>
                  Ask AI Support
                </button>
              </form>

              {supportReply && (
                <div style={{ marginTop: 12, padding: 12, background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
                  <div><strong>Answer:</strong> {supportReply.answer}</div>
                  {supportReply.delayClassification && (
                    <div style={{ marginTop: 6, fontSize: '0.84rem', color: '#475569' }}>
                      <strong>Ops Classification:</strong>{' '}
                      <span className="badge">{supportReply.delayClassification.reason}</span> —{' '}
                      {supportReply.delayClassification.details}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
