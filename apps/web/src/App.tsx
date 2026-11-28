import { Link, Route, Routes } from "react-router";
import { DocumentDetailPage } from "./pages/DocumentDetailPage";
import { DocumentListPage } from "./pages/DocumentListPage";

export function App() {
  return (
    <main className="page">
      <Routes>
        <Route path="/" element={<DocumentListPage />} />
        <Route path="/documents/:id" element={<DocumentDetailPage />} />
        <Route
          path="*"
          element={
            <p>
              Page not found. <Link to="/">Back to documents</Link>
            </p>
          }
        />
      </Routes>
    </main>
  );
}
