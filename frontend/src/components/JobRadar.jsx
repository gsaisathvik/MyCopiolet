import React, { useState, useEffect } from 'react';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;

// Mock list of initial jobs for high fidelity demonstration
const INITIAL_JOBS = [
  {
    id: 'job-1',
    title: 'Senior Frontend Engineer (React)',
    company: 'TechNovation AI',
    location: 'San Francisco, CA',
    type: 'Remote',
    experience: 'Senior',
    salary: '$140,000 - $185,000',
    matchScore: 98,
    skills: ['React', 'TypeScript', 'CSS/HTML', 'REST APIs'],
    description: 'We are seeking a Senior Frontend Engineer specialized in building highly responsive, premium web applications. You will spearhead our interface design system, collaborate with backend AI services, and optimize client-side rendering performance.'
  },
  {
    id: 'job-2',
    title: 'AI Fullstack Developer',
    company: 'NeuralSync Technologies',
    location: 'Austin, TX',
    type: 'Hybrid',
    experience: 'Mid-Senior',
    salary: '$130,000 - $165,000',
    matchScore: 95,
    skills: ['React', 'Node.js', 'Python', 'LLMs', 'Vector DBs'],
    description: 'Join our dynamic product team to integrate leading generative AI workflows into production codebases. You will build user experiences that leverage speech-to-text, real-time embeddings, and premium dashboard interfaces.'
  },
  {
    id: 'job-3',
    title: 'Lead Software Architect',
    company: 'CloudScale Inc.',
    location: 'Seattle, WA',
    type: 'On-site',
    experience: 'Lead / Principal',
    salary: '$180,000 - $220,000',
    matchScore: 89,
    skills: ['System Design', 'Go', 'Kubernetes', 'AWS', 'Distributed Systems'],
    description: 'Lead the next generation of cloud architectures. Direct system scaling strategies, mentor engineering teams, and design high-throughput, low-latency APIs for global consumer traffic.'
  },
  {
    id: 'job-4',
    title: 'DevOps & Infrastructure Engineer',
    company: 'SaaSify',
    location: 'Denver, CO',
    type: 'Remote',
    experience: 'Mid-Senior',
    salary: '$125,000 - $155,000',
    matchScore: 92,
    skills: ['Docker', 'Terraform', 'CI/CD', 'Linux', 'AWS'],
    description: 'Design, configure, and maintain robust infrastructure pipelines. Ensure reliable blue-green deployment strategies, automate build validations, and optimize server uptimes.'
  },
  {
    id: 'job-5',
    title: 'Junior React UI Developer',
    company: 'PixelPerfect Labs',
    location: 'New York, NY',
    type: 'Hybrid',
    experience: 'Junior',
    salary: '$85,000 - $105,000',
    matchScore: 91,
    skills: ['React', 'JavaScript', 'HTML5', 'TailwindCSS'],
    description: 'Kickstart your tech career building stunning web components. Implement responsive styling, refine state management pipelines, and learn best practices in Agile software release cycles.'
  },
  {
    id: 'job-6',
    title: 'Product Manager - AI Products',
    company: 'OmniAI Corp',
    location: 'San Francisco, CA',
    type: 'Hybrid',
    experience: 'Mid-Senior',
    salary: '$150,000 - $190,000',
    matchScore: 87,
    skills: ['Product Lifecycle', 'AI/ML Concepts', 'User Research', 'Agile'],
    description: 'Coordinate cross-functional development lifecycles for intelligent workflow assistants. Define feature roadmaps, capture customer sentiment logs, and align product builds with commercial business targets.'
  }
];

export default function JobRadar({ token, user, onLogout, onBackToLanding, onGoToPanel, onGoToNotetaker, showToast }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [locationQuery, setLocationQuery] = useState('');
  const [isDetectingLocation, setIsDetectingLocation] = useState(false);
  const [selectedTypes, setSelectedTypes] = useState({ Remote: true, Hybrid: true, 'On-site': true });
  const [selectedExperience, setSelectedExperience] = useState('All');
  const [savedJobIds, setSavedJobIds] = useState(() => {
    try {
      const saved = localStorage.getItem('radar_saved_job_ids');
      return saved ? JSON.parse(saved) : [];
    } catch (_) {
      return [];
    }
  });
  const [showSavedOnly, setShowSavedOnly] = useState(false);
  const [selectedJob, setSelectedJob] = useState(INITIAL_JOBS[0]);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [hasApplied, setHasApplied] = useState(false);

  // Sync saved jobs with localStorage
  useEffect(() => {
    localStorage.setItem('radar_saved_job_ids', JSON.stringify(savedJobIds));
  }, [savedJobIds]);

  // Handle location auto-detection simulation
  const handleAutoDetectLocation = () => {
    setIsDetectingLocation(true);
    if (showToast) showToast('Scanning local gateway IP for location details...');
    
    setTimeout(() => {
      // Simulate detection based on mock network lookup
      setLocationQuery('San Francisco, CA');
      setIsDetectingLocation(false);
      if (showToast) showToast('Location detected: San Francisco, CA');
    }, 1200);
  };

  // Toggle saving a job
  const handleToggleSaveJob = (id, e) => {
    if (e) e.stopPropagation();
    if (savedJobIds.includes(id)) {
      setSavedJobIds(savedJobIds.filter(item => item !== id));
      if (showToast) showToast('Removed job from bookmarks.');
    } else {
      setSavedJobIds([...savedJobIds, id]);
      if (showToast) showToast('Job saved successfully!');
    }
  };

  // Toggle individual job types filter
  const handleTypeFilterChange = (type) => {
    setSelectedTypes({
      ...selectedTypes,
      [type]: !selectedTypes[type]
    });
  };

  // Handle alerts toggle
  const handleToggleAlerts = () => {
    const nextVal = !alertsEnabled;
    setAlertsEnabled(nextVal);
    if (showToast) {
      showToast(nextVal ? 'Search matching alerts successfully registered!' : 'Job alerts unsubscribed.');
    }
  };

  // Simulate applying for a job
  const handleApply = () => {
    setIsApplying(true);
    setTimeout(() => {
      setIsApplying(false);
      setHasApplied(true);
      if (showToast) showToast('Application submitted! Prep for your interview with our AI Copilot!');
    }, 1500);
  };

  // Filter jobs based on active search state
  const filteredJobs = INITIAL_JOBS.filter(job => {
    // 1. Search Query (Title, Company, Skills)
    const matchesSearch = searchQuery.trim() === '' || 
      job.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      job.company.toLowerCase().includes(searchQuery.toLowerCase()) ||
      job.skills.some(skill => skill.toLowerCase().includes(searchQuery.toLowerCase()));

    // 2. Location
    const matchesLocation = locationQuery.trim() === '' ||
      job.location.toLowerCase().includes(locationQuery.toLowerCase());

    // 3. Work Type
    const matchesType = selectedTypes[job.type];

    // 4. Experience Level
    const matchesExperience = selectedExperience === 'All' ||
      job.experience.toLowerCase().includes(selectedExperience.toLowerCase()) ||
      (selectedExperience === 'Senior' && job.experience === 'Lead / Principal');

    // 5. Saved Only
    const matchesSaved = !showSavedOnly || savedJobIds.includes(job.id);

    return matchesSearch && matchesLocation && matchesType && matchesExperience && matchesSaved;
  });

  // Ensure currently selected job remains valid, or fallback to first filtered job
  useEffect(() => {
    if (filteredJobs.length > 0) {
      const isStillInList = filteredJobs.some(j => j.id === selectedJob?.id);
      if (!isStillInList) {
        setSelectedJob(filteredJobs[0]);
        setHasApplied(false);
      }
    } else {
      setSelectedJob(null);
      setHasApplied(false);
    }
  }, [filteredJobs, selectedJob]);

  return (
    <div className="interview-panel-root notetaker-root">
      {/* 1. Main Premium Navigation Header */}
      <header className="setup-navbar">
        <div className="setup-navbar-left" onClick={onBackToLanding} style={{ cursor: 'pointer' }}>
          <div className="setup-navbar-logo"><i className="fa-solid fa-brain"></i></div>
          <div className="setup-navbar-title">My Interview Copilot</div>
        </div>

        <nav className="setup-navbar-tabs">
          <button onClick={onBackToLanding} className="setup-tab-item" type="button">
            <i className="fa-solid fa-house"></i> Home
          </button>
          <button onClick={() => showToast('Dashboard feature is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-chart-line"></i> Dashboard
          </button>
          <button onClick={() => showToast('Mock Interview feature is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-video"></i> Mock Interview
          </button>
          <button onClick={() => showToast('Meetings scheduler is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-calendar-days"></i> Meetings
          </button>
          <button onClick={() => showToast('History log is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-clock-rotate-left"></i> History
          </button>
          <button onClick={() => showToast('Reminders scheduling feature is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-bell"></i> Reminders
          </button>
        </nav>

        <div className="setup-navbar-right">
          <button onClick={onGoToPanel} className="setup-action-btn btn-copilot" type="button">
            <i className="fa-solid fa-rocket"></i> AI Copilot
          </button>
          <button onClick={onGoToNotetaker} className="setup-action-btn btn-notetaker" type="button">
            <i className="fa-solid fa-microphone"></i> Notetaker
          </button>
          <button onClick={(e) => e.preventDefault()} className="setup-action-btn btn-radar active" type="button">
            <i className="fa-solid fa-briefcase"></i> Job Radar
          </button>
          <div className="setup-lang-picker">
            <i className="fa-solid fa-globe"></i> US EN
          </div>
          <button onClick={onLogout} className="setup-logout-btn" type="button">
            <i className="fa-solid fa-arrow-right-from-bracket"></i> Logout
          </button>
        </div>
      </header>

      <div style={{width: "100%", height: "100vh", display: "flex", alignItems: "center", justifyContent: "center"}}>
        <h1>This is Job Radar Page</h1>
      </div>
    </div>
  );
}
