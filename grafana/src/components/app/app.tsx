import React from 'react';
import { Route, Routes } from 'react-router-dom';
import LandingPage from '../../admin/landing-page';
import DatabasePage from '../../admin/database-page';
import DatabasesPage from '../../admin/databases-page';
import TokensPage from '../../admin/tokens-page';

function App() {
  return (
    <Routes>
      <Route path="databases" element={<DatabasesPage />} />
      <Route path="databases/:name" element={<DatabasePage />} />
      <Route path="tokens" element={<TokensPage />} />
      <Route path="*" element={<LandingPage />} />
    </Routes>
  );
}

export default App;
