# AI Interview Assistant & Copilot

An AI-powered interview copilot that captures screen questions via OCR, streams real-time AI suggestions, records dual-channel speech, and saves structured session transcripts.

---

## Prerequisites

Before running the application, make sure you have the following installed on your system:
- **Node.js** (v18 or higher recommended)
- **NPM** (v9 or higher)
- **Git**

---

## 1. Clone the Repository
```bash
git clone https://github.com/gsaisathvik/MyCopiolet.git
cd MyCopiolet
```

---

## 2. Install Dependencies

You must install dependencies in the root folder, backend, frontend, and overlay-ai folders:

```bash
# Install root package dependencies (for the development startup runner)
npm install

# Install backend dependencies
cd backend
npm install

# Install frontend dependencies
cd ../frontend
npm install

# Install Electron desktop overlay dependencies
cd ../overlay-ai
npm install

# Go back to the root directory
cd ..
```

---

## 3. Configure Environment Variables

Create `.env` files in both the `backend` and `overlay-ai` directories to store your API keys.

### Backend `.env`
Create `backend/.env` with the following variables:
```env
PORT=4000
JWT_SECRET=super-secret-copilot-key-2026-xyz
DEEPGRAM_API_KEY=your_deepgram_api_key_here
OPENAI_API_KEY=your_openai_api_key_here
MONGODB_URI=your_mongodb_connection_uri_here
```

### Electron App `.env`
Create `overlay-ai/.env` with the following variables:
```env
DEEPGRAM_API_KEY=your_deepgram_api_key_here
GROQ_API_KEY=your_groq_api_key_here
OPENAI_API_KEY=your_openai_api_key_here
```

---

## 4. Run the Application in Development Mode

To start all services concurrently (Vite frontend dev server, Express backend server, and the Electron desktop app overlay), run the following command in the **root folder**:

```bash
npm run dev
```

---

## 5. Build for Production (Packaging)

To package the Electron application for distribution:

### Rebuild Frontend Assets
```bash
cd frontend
npm run build
```

### Package the Installer
```bash
cd ../overlay-ai
npm run build
```
The packaged installer executable (`.exe` on Windows) will be generated inside the `overlay-ai/dist` directory.


