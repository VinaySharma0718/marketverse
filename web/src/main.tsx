import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Route, Routes, Navigate } from "react-router-dom";
import "./styles.css";
import { useAuth } from "./lib/hooks";
import { Layout } from "./components/Layout";
import { AuthPage } from "./pages/Auth";
import { Overview } from "./pages/Overview";
import { Arena } from "./pages/Arena";
import { WorldMarkets, Crypto, Options } from "./pages/Global";
import { Markets, News } from "./pages/Markets";
import { Terminal } from "./pages/Terminal";
import { Screener, Research } from "./pages/Screener";
import { Trading, Portfolio, Watchlists } from "./pages/Trading";
import { Mentor, DNA } from "./pages/Intelligence";
import { Learn, LessonPage, QuizPage } from "./pages/Learn";
import { VirtualHome, VirtualMarket, VirtualCompany } from "./pages/Virtual";
import { Competitions, Institutions, InstitutionDetail, Settings } from "./pages/Community";
import { MeridianEngine, StressLab, QuantLab } from "./pages/Meridian";
import { MarketMakingLab, StatArbLab, ExecutionLab, RegimeLab, Tournament } from "./pages/QuantResearch";

function App() {
  const { token } = useAuth();
  const publicFlow = /^\/(verify|reset)/.test(location.pathname) && new URLSearchParams(location.search).has("token");
  if (!token || publicFlow) return <AuthPage />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Arena />} />
        <Route path="overview" element={<Overview />} />
        <Route path="world" element={<WorldMarkets />} />
        <Route path="crypto" element={<Crypto />} />
        <Route path="options" element={<Options />} />
        <Route path="markets" element={<Markets />} />
        <Route path="terminal" element={<Navigate to="/terminal/AAPL" replace />} />
        <Route path="terminal/:symbol" element={<Terminal />} />
        <Route path="screener" element={<Screener />} />
        <Route path="research" element={<Research />} />
        <Route path="news" element={<News />} />
        <Route path="trading" element={<Trading />} />
        <Route path="portfolio" element={<Portfolio />} />
        <Route path="watchlists" element={<Watchlists />} />
        <Route path="mentor" element={<Mentor />} />
        <Route path="dna" element={<DNA />} />
        <Route path="learn" element={<Learn />} />
        <Route path="learn/lesson/:id" element={<LessonPage />} />
        <Route path="learn/quiz/:id" element={<QuizPage />} />
        <Route path="virtual" element={<VirtualHome />} />
        <Route path="virtual/:id" element={<VirtualMarket />} />
        <Route path="virtual/company/:cid" element={<VirtualCompany />} />
        <Route path="competitions" element={<Competitions />} />
        <Route path="institutions" element={<Institutions />} />
        <Route path="institutions/:id" element={<InstitutionDetail />} />
        <Route path="settings" element={<Settings />} />
        <Route path="meridian" element={<MeridianEngine />} />
        <Route path="meridian/stress" element={<StressLab />} />
        <Route path="meridian/quantlab" element={<QuantLab />} />
        <Route path="quant/market-making" element={<MarketMakingLab />} />
        <Route path="quant/stat-arb" element={<StatArbLab />} />
        <Route path="quant/execution" element={<ExecutionLab />} />
        <Route path="quant/regimes" element={<RegimeLab />} />
        <Route path="quant/tournament" element={<Tournament />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><BrowserRouter><App /></BrowserRouter></React.StrictMode>);
