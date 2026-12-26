import type { Player, Team } from './types.js';

/** All teams and players are fictional. Order is the batting order; "*" keeps wicket, "+" bowls. */
const SQUADS: Record<string, { name: string; short: string; players: string[] }> = {
  DEC: {
    name: 'Deccan Dynamos',
    short: 'DEC',
    players: ['Arnav Mahato', 'Ishaan Bhowmick', 'Kabir Tudu', 'Rohan Sinhal*', 'Vedant Oraon', 'Samar Quadri+', 'Nikhil Hembram+', 'Farhan Lodhi+', 'Pratik Murmu+', 'Yash Kerketta+', 'Tarun Bedi+'],
  },
  KNK: {
    name: 'Konkan Kites',
    short: 'KNK',
    players: ['Advait Parulekar', 'Neel Sawardekar', 'Omkar Dalvi', 'Reyansh Kudale*', 'Siddhant Rane', 'Zaid Mulla+', 'Harsh Gaonkar+', 'Tejas Lotlikar+', 'Aarav Shirke+', 'Imran Borkar+', 'Chetan Naik+'],
  },
  MLB: {
    name: 'Malabar Monsoon',
    short: 'MLB',
    players: ['Abhinav Kurup', 'Dev Panikkar', 'Joel Thekkan', 'Midhun Variyar*', 'Rishi Nambiar', 'Sreehari Pillai+', 'Basil Chacko+', 'Naveen Kaimal+', 'Fahad Koya+', 'Gokul Marar+', 'Ajmal Kunju+'],
  },
  THR: {
    name: 'Thar Raiders',
    short: 'THR',
    players: ['Bhavesh Rathi', 'Kunal Shekhawat', 'Lakshya Bishnoi', 'Manav Purohit*', 'Parth Solanki', 'Devraj Gehlot+', 'Uday Charan+', 'Jai Bhati+', 'Mohsin Khilji+', 'Raghav Dhaka+', 'Vikram Meghwal+'],
  },
};

export function buildTeam(code: keyof typeof SQUADS | string, side: 0 | 1): Team {
  const squad = SQUADS[code];
  if (!squad) throw new Error(`Unknown team ${code}`);
  return {
    name: squad.name,
    short: squad.short,
    players: squad.players.map(
      (raw, position): Player => ({
        id: side * 11 + position,
        name: raw.replace(/[*+]/g, ''),
        team: side,
        position,
        bowls: raw.endsWith('+'),
        keeper: raw.endsWith('*'),
      }),
    ),
  };
}
