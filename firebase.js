import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getDatabase } from 'firebase/database';

const firebaseConfig = {
  apiKey: "AIzaSyAt-fB8i-JkzAZYkQMiWEMjAqrX7t-y0E8",
  authDomain: "pk-party.firebaseapp.com",
  databaseURL: "https://pk-party-default-rtdb.firebaseio.com",
  projectId: "pk-party",
  storageBucket: "pk-party.firebasestorage.app",
  messagingSenderId: "928876511008",
  appId: "1:928876511008:web:8cc6d38fb60269f8636145",
  measurementId: "G-0JCPWCDG37"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const database = getDatabase(app);
